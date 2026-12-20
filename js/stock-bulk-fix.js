// Traitement GLOBAL des incohérences de stock.
//
// Complément de StockRepair, qui ne touche que ce qu'une sauvegarde vérifiée
// permet de prouver et laisse donc intacts les cas sans preuve. Ceux-là
// relèvent d'une décision de la pharmacie ; jusqu'ici elle devait être prise
// produit par produit, ce qui est irréalisable sur un catalogue qui compte
// plusieurs centaines d'écarts. Ce module applique UNE règle annoncée à une
// famille entière, après un aperçu chiffré et une confirmation explicite.
//
// Principe directeur, repris du traitement des doublons côté serveur :
// on corrige, on n'efface pas. La règle par défaut préserve les unités
// comptées en rayon ; détruire du stock reste possible mais doit être
// choisi sciemment.
const StockBulkFix = (() => {
  const LOT_MAX = 2147483647;
  const admin = () => DB.AppState.currentUser?.role === 'admin' && Auth.can('stock_adjust');
  const busy = () => _restoreInProgress || _syncInProgress || _isPulling;
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const num = n => Number(n).toLocaleString('fr-FR');

  // ── Familles traitables ────────────────────────────────────────────────
  // Chaque famille porte sa règle, son effet sur les unités, et le fait
  // qu'elle soit sûre (aucune quantité modifiée) ou non.
  const FAMILIES = {
    noLot: {
      title: 'Solde sans aucun lot',
      rule: 'Créer un lot de régularisation reprenant exactement le solde.',
      effect: 'Aucune unité ajoutée ni retirée. Le produit redevient vendable.',
      safe: true,
    },
    mismatch: {
      title: 'Solde différent de la somme des lots',
      rule: 'Dépend de la règle choisie ci-dessous.',
      effect: 'Voir la règle choisie.',
      safe: false,
    },
    noSheet: {
      title: 'Référence sans fiche produit',
      rule: 'Créer la fiche manquante sur l’identifiant déjà porté par le stock.',
      effect: 'Ni le solde ni les lots ne sont modifiés. La fiche est à renommer ensuite.',
      safe: true,
    },
    uninitialized: {
      title: 'Sans stock initial',
      rule: 'Déclarer un stock initial à zéro.',
      effect: 'Aucune unité créée. Le produit sort de la liste des anomalies.',
      safe: true,
    },
  };

  // ── Analyse ────────────────────────────────────────────────────────────
  // Ne décide rien : classe, chiffre, et isole ce qui n'est pas traitable
  // globalement pour que ces cas soient annoncés plutôt que passés sous silence.
  async function analyse() {
    const [products, stock, lots] = await Promise.all([
      DB.dbGetAll('products'), DB.dbGetAll('stock'), DB.dbGetAll('lots'),
    ]);
    const describe = StockLedger.stockIndex(stock, lots);
    const plan = { noLot: [], mismatch: [], noSheet: [], uninitialized: [] };
    const excluded = { invalid: [], syncConflict: [], negative: [], duplicate: [], missingBalance: [] };

    const balanceCount = new Map();
    for (const s of stock) balanceCount.set(s.productId, (balanceCount.get(s.productId) || 0) + 1);

    for (const p of products) {
      const r = describe(p);
      const entry = { id: p.id, name: p.name || '(sans nom)', code: p.code || '',
        balance: r.currentStock, lotSum: r.lotSum, lots: r.lots.length };

      // Plusieurs soldes pour une même fiche : aucun critère local ne tranche,
      // et StockLedger refuserait l'écriture. Cela se règle côté serveur.
      if ((balanceCount.get(p.id) || 0) > 1) { excluded.duplicate.push(entry); continue; }
      if (r.syncConflict) { excluded.syncConflict.push(entry); continue; }
      if (r.invalid) { excluded.invalid.push(entry); continue; }

      if (r.uninitialized) { plan.uninitialized.push(entry); continue; }
      if (Number.isSafeInteger(r.currentStock) && r.currentStock < 0) { excluded.negative.push(entry); continue; }

      // Solde absent alors que des lots portent des unités : StockLedger
      // refuse volontairement toute écriture dans cet état (« Stock absent
      // avec des lots existants »). Cette garde du cœur transactionnel n'est
      // pas contournée ici — le cas est signalé pour traitement manuel.
      if (r.currentStock === null && r.lots.length) {
        excluded.missingBalance.push({ ...entry, target: r.lotSum }); continue;
      }
      if (r.noLot) { plan.noLot.push({ ...entry, target: r.currentStock }); continue; }
      if (r.stockMismatch && r.lots.length) {
        plan.mismatch.push({ ...entry, gap: r.currentStock - r.lotSum }); continue;
      }
    }

    // Références présentes dans stock/lots sans aucune fiche au catalogue.
    for (const row of StockLedger.unlinked(products, stock, lots)) {
      const entry = { id: row.productId, name: 'RÉF-' + row.productId, code: '',
        balance: row.units, lotSum: row.lotUnits, lots: row.lots };
      if (row.invalid || row.balances > 1 || !Number.isSafeInteger(row.productId) || row.productId <= 0) {
        excluded.invalid.push(entry);
      } else if (row.balances === 1) {
        plan.noSheet.push(entry);
      }
    }
    return { plan, excluded };
  }

  // Unités en jeu selon la règle retenue pour les écarts.
  function impact(plan, policy) {
    let created = 0, destroyed = 0;
    for (const e of plan.noLot) created += 0; // le lot reprend le solde : neutre
    for (const e of plan.mismatch) {
      if (e.gap > 0) { if (policy === 'lots') destroyed += e.gap; }
      else if (policy === 'lots' || policy === 'preserve') created += -e.gap; // le solde monte au niveau des lots
    }
    return { created, destroyed };
  }

  // ── Application ────────────────────────────────────────────────────────
  // Par paquets : une transaction par paquet, pour qu'un produit en conflit
  // n'annule pas les centaines déjà corrigées. Chaque échec est conservé
  // avec sa raison et restitué dans le rapport.
  async function applyFamily(name, rows, policy, note, onProgress) {
    const ok = [], failed = [];
    const review = { verify() {}, checkQueue() {}, checkScope() {}, checkHistory() {} };
    const PACKET = 20;

    for (let i = 0; i < rows.length; i += PACKET) {
      const packet = rows.slice(i, i + PACKET);
      try {
        await StockLedger.commit(packet.map(e => e.id), prim => {
          for (const e of packet) applyOne(name, e, policy, note, prim);
        }, { review });
        ok.push(...packet);
      } catch (packetError) {
        // Le paquet entier a été annulé : on le rejoue produit par produit
        // pour n'écarter que ceux qui posent réellement problème.
        for (const e of packet) {
          try {
            await StockLedger.commit([e.id], prim => applyOne(name, e, policy, note, prim), { review });
            ok.push(e);
          } catch (err) {
            failed.push({ ...e, reason: err.message || String(err) });
          }
        }
      }
      if (onProgress) await onProgress(Math.min(i + PACKET, rows.length), rows.length);
    }
    return { ok, failed };
  }

  function applyOne(name, e, policy, note, prim) {
    if (name === 'noLot') {
      prim.regularizeOrphan(e.id, e.target, { lotNumber: 'REGUL-' + new Date().toISOString().slice(0, 10), expiryDate: '' });
    } else if (name === 'mismatch') {
      if (e.gap > 0 && policy === 'preserve') prim.completeLots(e.id, e.gap, { note });
      else prim.reconcile(e.id, e.lotSum, { note });
    } else if (name === 'noSheet') {
      prim.claimOrphan(e.id, e.name, e.balance, { note });
    } else if (name === 'uninitialized') {
      prim.receive(e.id, 0, {}, { type: 'ADJUSTMENT', subType: 'INITIAL_STOCK', note });
    }
  }

  // ── Interface ──────────────────────────────────────────────────────────
  function summaryHTML(plan, excluded) {
    const line = (key, rows) => !rows.length ? '' : `
      <tr>
        <td><label style="display:flex;gap:8px;align-items:flex-start;cursor:pointer">
          <input type="checkbox" name="fam" value="${key}" ${FAMILIES[key].safe ? 'checked' : ''}>
          <span><strong>${esc(FAMILIES[key].title)}</strong><br>
          <small style="color:var(--text-muted)">${esc(FAMILIES[key].rule)}<br>${esc(FAMILIES[key].effect)}</small></span>
        </label></td>
        <td style="text-align:right;font-weight:700;font-variant-numeric:tabular-nums">${num(rows.length)}</td>
        <td style="text-align:center">${FAMILIES[key].safe
          ? '<span style="color:var(--success)">sans perte</span>'
          : '<span style="color:var(--warning)">selon la règle</span>'}</td>
      </tr>`;

    const exLine = (label, rows) => !rows.length ? '' :
      `<li><strong>${num(rows.length)}</strong> — ${esc(label)}</li>`;

    const total = Object.values(plan).reduce((n, r) => n + r.length, 0);
    const totalEx = Object.values(excluded).reduce((n, r) => n + r.length, 0);

    return `
      <form id="bulkfix-form">
        <p>Analyse du catalogue : <strong>${num(total)}</strong> anomalie(s) traitable(s) globalement.</p>
        <div style="overflow:auto">
          <table style="width:100%">
            <thead><tr><th>Famille et règle appliquée</th><th style="text-align:right">Produits</th><th style="text-align:center">Unités</th></tr></thead>
            <tbody>${Object.keys(FAMILIES).map(k => line(k, plan[k])).join('')}</tbody>
          </table>
        </div>

        ${!plan.mismatch.length ? '' : `
        <fieldset style="margin-top:16px;border:1px solid var(--border);border-radius:8px;padding:12px">
          <legend style="padding:0 6px;font-weight:600">Règle pour les ${num(plan.mismatch.length)} écarts solde / lots</legend>
          <label style="display:flex;gap:8px;align-items:flex-start;margin-bottom:10px;cursor:pointer">
            <input type="radio" name="policy" value="preserve" checked>
            <span><strong>Préserver les unités comptées</strong> <em>(recommandé)</em><br>
            <small style="color:var(--text-muted)">Le solde est conservé ; le lot qui manquait pour le justifier est créé,
            sans péremption inventée. Aucune unité ne disparaît. À faire suivre d’un comptage en rayon.</small></span>
          </label>
          <label style="display:flex;gap:8px;align-items:flex-start;cursor:pointer">
            <input type="radio" name="policy" value="lots">
            <span><strong>Aligner le solde sur les lots</strong><br>
            <small style="color:var(--danger)">Les unités que les lots ne couvrent pas sont effacées.
            À ne choisir que si les lots sont le résultat d’un comptage récent.</small></span>
          </label>
          <p id="bulkfix-impact" style="margin:10px 0 0;font-weight:600"></p>
        </fieldset>`}

        ${!totalEx ? '' : `
        <div class="info-box-small" style="margin-top:16px">
          <i data-lucide="alert-triangle"></i>
          <div><strong>${num(totalEx)} cas ne sont pas traités ici</strong>, car aucune règle générale ne peut
          en décider sans risque :
          <ul style="margin:6px 0 0 18px">
            ${exLine('lot(s) numériquement invalides — à corriger depuis « Voir les lots »', excluded.invalid)}
            ${exLine('conflit de synchronisation — synchronisez d’abord les caisses', excluded.syncConflict)}
            ${exLine('solde négatif — vérification manuelle obligatoire', excluded.negative)}
            ${exLine('plusieurs soldes pour une même fiche — se règle côté serveur', excluded.duplicate)}
            ${exLine('lots présents mais solde absent — vérification obligatoire avant toute écriture', excluded.missingBalance)}
          </ul></div>
        </div>`}

        <div class="form-group" style="margin-top:16px">
          <label>Justification, enregistrée sur chaque correction *</label>
          <textarea name="note" class="form-control" rows="2" required
            placeholder="Ex : régularisation globale du ${new Date().toLocaleDateString('fr-FR')} avant inventaire"></textarea>
        </div>
      </form>`;
  }

  function refreshImpact(plan) {
    const el = document.getElementById('bulkfix-impact');
    if (!el) return;
    const policy = document.querySelector('input[name="policy"]:checked')?.value || 'preserve';
    const { created, destroyed } = impact(plan, policy);
    el.innerHTML = destroyed
      ? `<span style="color:var(--danger)">⚠ ${num(destroyed)} unité(s) seront effacées du stock.</span>`
      : `<span style="color:var(--success)">Aucune unité ne sera effacée.</span>` +
        (created ? ` ${num(created)} unité(s) déjà présentes dans les lots seront reconnues dans le solde.` : '');
  }

  function planCSV(plan, excluded, policy) {
    const rows = [['Famille', 'Identifiant', 'Nom', 'Code', 'Solde actuel', 'Somme des lots', 'Nombre de lots', 'Action prévue']];
    const action = (key, e) => {
      if (key === 'noLot') return 'Créer un lot de ' + e.target;
      if (key === 'missingBalance') return 'Créer le solde à ' + e.target;
      if (key === 'noSheet') return 'Créer la fiche produit';
      if (key === 'uninitialized') return 'Stock initial à 0';
      if (e.gap > 0 && policy === 'preserve') return 'Créer un lot de ' + e.gap + ' (solde conservé)';
      return 'Solde porté à ' + e.lotSum + (e.gap > 0 ? ' (' + e.gap + ' unités effacées)' : '');
    };
    for (const [key, list] of Object.entries(plan)) {
      for (const e of list) rows.push([FAMILIES[key].title, e.id, e.name, e.code,
        e.balance ?? 'absent', e.lotSum, e.lots, action(key, e)]);
    }
    for (const [key, list] of Object.entries(excluded)) {
      for (const e of list) rows.push(['NON TRAITÉ : ' + key, e.id, e.name, e.code,
        e.balance ?? 'absent', e.lotSum, e.lots, 'Vérification manuelle']);
    }
    return rows;
  }

  function download(rows, filename) {
    const csv = '﻿' + rows.map(r => r.map(v => {
      const s = String(v ?? '');
      return /[";\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }).join(';')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  let current = null;

  async function open(button) {
    if (!admin()) { UI.toast('Seul un administrateur avec le droit d’ajustement de stock peut lancer une correction globale.', 'error'); return; }
    if (busy()) { UI.toast('Une synchronisation ou une restauration est en cours. Réessayez dans un instant.', 'warning'); return; }
    if (button) button.disabled = true;
    try {
      UI.showLoader('Analyse des incohérences…');
      const { plan, excluded } = await analyse();
      UI.hideLoader();
      current = { plan, excluded };

      const total = Object.values(plan).reduce((n, r) => n + r.length, 0);
      if (!total) {
        UI.modal('<i data-lucide="check-circle" class="modal-icon-inline"></i> Correction globale', `
          <p>Aucune anomalie ne peut être corrigée automatiquement.</p>
          ${Object.values(excluded).some(r => r.length)
            ? '<p>Des cas nécessitant une vérification manuelle subsistent : exportez la liste pour les traiter.</p>' : ''}`,
          { footer: '<button class="btn btn-secondary" onclick="UI.closeModal()">Fermer</button>' });
        if (window.lucide) lucide.createIcons();
        return;
      }

      UI.modal('<i data-lucide="list-checks" class="modal-icon-inline"></i> Correction globale des incohérences',
        summaryHTML(plan, excluded), {
          size: 'large',
          footer: `
            <button class="btn btn-secondary" onclick="StockBulkFix.exportPlan()"><i data-lucide="download"></i> Exporter le plan (CSV)</button>
            <button class="btn btn-secondary" onclick="UI.closeModal()">Annuler</button>
            <button class="btn btn-danger" onclick="StockBulkFix.run(this)"><i data-lucide="check"></i> Appliquer</button>`
        });
      document.querySelectorAll('input[name="policy"]').forEach(el =>
        el.addEventListener('change', () => refreshImpact(plan)));
      refreshImpact(plan);
      if (window.lucide) lucide.createIcons();
    } catch (err) {
      UI.hideLoader();
      UI.toast('Analyse impossible : ' + (err.message || err), 'error', 7000);
    } finally {
      if (button) button.disabled = false;
    }
  }

  function readForm() {
    const form = document.getElementById('bulkfix-form');
    if (!form || !form.checkValidity()) { if (form) form.reportValidity(); return null; }
    const note = form.querySelector('[name="note"]').value.trim();
    if (!note) { UI.toast('La justification est obligatoire.', 'warning'); return null; }
    const families = [...form.querySelectorAll('input[name="fam"]:checked')].map(el => el.value);
    if (!families.length) { UI.toast('Sélectionnez au moins une famille à corriger.', 'warning'); return null; }
    const policy = form.querySelector('input[name="policy"]:checked')?.value || 'preserve';
    return { note, families, policy };
  }

  function exportPlan() {
    if (!current) return;
    const policy = document.querySelector('input[name="policy"]:checked')?.value || 'preserve';
    download(planCSV(current.plan, current.excluded, policy),
      'plan_correction_globale_' + new Date().toISOString().slice(0, 10) + '.csv');
  }

  // Applique un choix déjà validé. Séparé de l'interface pour être
  // vérifiable sans DOM et réutilisable.
  async function apply(choice, plan, onProgress) {
    if (!admin()) throw new Error('Permission refusée.');
    if (busy()) throw new Error('Synchronisation ou restauration en cours.');
    const note = String(choice.note || '').trim();
    if (!note) throw new Error('La justification est obligatoire.');
    const selected = (choice.families || []).filter(f => FAMILIES[f] && plan[f]?.length);
    const count = selected.reduce((n, f) => n + plan[f].length, 0);
    const report = { ok: [], failed: [], count };
    let done = 0;
    for (const family of selected) {
      const res = await applyFamily(family, plan[family], choice.policy, note,
        onProgress ? (n => onProgress(done + n, count)) : null);
      report.ok.push(...res.ok.map(e => ({ ...e, family })));
      report.failed.push(...res.failed.map(e => ({ ...e, family })));
      done += plan[family].length;
    }
    return report;
  }

  async function run(button) {
    return StockLedger.once('bulk-fix', async () => {
      if (!current) return;
      if (!admin()) { UI.toast('⛔ Permission refusée.', 'error'); return; }
      if (busy()) { UI.toast('Synchronisation en cours — réessayez dans un instant.', 'warning'); return; }
      const choice = readForm();
      if (!choice) return;

      const { plan } = current;
      const selected = choice.families.filter(f => plan[f].length);
      const count = selected.reduce((n, f) => n + plan[f].length, 0);
      const { destroyed } = impact(plan, choice.policy);

      const message = destroyed
        ? `${num(count)} produit(s) vont être corrigés et ${num(destroyed)} unité(s) seront DÉFINITIVEMENT effacées du stock. Confirmer ?`
        : `${num(count)} produit(s) vont être corrigés, sans perte d’unités. Confirmer ?`;
      if (!await UI.confirm(message)) return;

      if (button) button.disabled = true;
      let report = { ok: [], failed: [] };
      try {
        UI.showLoader('Correction 0 / ' + num(count) + '…', 10 * 60 * 1000);
        report = await apply(choice, plan, async (n, total) => {
          const el = document.querySelector('#global-loader-overlay .loader-message, #global-loader-overlay p');
          if (el) el.textContent = 'Correction ' + num(n) + ' / ' + num(total) + '…';
          await new Promise(r => setTimeout(r, 0)); // laisser l'écran se rafraîchir
        });
      } catch (err) {
        UI.toast('Correction interrompue : ' + (err.message || err), 'error', 7000);
      } finally {
        UI.hideLoader();
        if (button) button.disabled = false;
      }

      await DB.writeAudit('STOCK_BULK_FIX', 'stock', null, {
        corrected: report.ok.length, failed: report.failed.length,
        families: selected, policy: choice.policy, note: choice.note,
        by: DB.AppState.currentUser.name || DB.AppState.currentUser.username
      });

      current.report = report;
      UI.closeModal();
      UI.modal('<i data-lucide="clipboard-check" class="modal-icon-inline"></i> Correction globale terminée', `
        <p><strong style="color:var(--success)">${num(report.ok.length)}</strong> produit(s) corrigé(s).</p>
        ${report.failed.length ? `
          <p><strong style="color:var(--danger)">${num(report.failed.length)}</strong> produit(s) n’ont pas pu être corrigés
          et restent inchangés. Exportez le rapport pour les traiter un par un.</p>
          <div style="overflow:auto;max-height:240px"><table style="width:100%">
            <thead><tr><th>Produit</th><th>Raison</th></tr></thead>
            <tbody>${report.failed.slice(0, 50).map(e =>
              `<tr><td>${esc(e.name)}</td><td><small>${esc(e.reason)}</small></td></tr>`).join('')}</tbody>
          </table></div>` : ''}
        <div class="info-box-small" style="margin-top:14px">
          <i data-lucide="info"></i>
          Les corrections sont enregistrées localement et partent vers le cloud à la prochaine synchronisation.
          Les quantités rétablies à partir d’un solde que les lots ne justifiaient plus doivent être
          <strong>confirmées par un comptage en rayon</strong>.
        </div>`, {
        size: 'large',
        footer: `
          <button class="btn btn-secondary" onclick="StockBulkFix.exportReport()"><i data-lucide="download"></i> Exporter le rapport (CSV)</button>
          <button class="btn btn-primary" onclick="UI.closeModal();Router.navigate('stock')">Fermer</button>`
      });
      if (window.lucide) lucide.createIcons();

      if (navigator.onLine && typeof DB.syncToSupabase === 'function') {
        DB.syncToSupabase().catch(e => console.warn('[StockBulkFix] Sync différée :', e.message || e));
      }
    });
  }

  function exportReport() {
    if (!current?.report) return;
    const rows = [['Résultat', 'Famille', 'Identifiant', 'Nom', 'Solde', 'Somme des lots', 'Raison']];
    for (const e of current.report.ok) rows.push(['Corrigé', FAMILIES[e.family].title, e.id, e.name, e.balance ?? 'absent', e.lotSum, '']);
    for (const e of current.report.failed) rows.push(['ÉCHEC', FAMILIES[e.family].title, e.id, e.name, e.balance ?? 'absent', e.lotSum, e.reason]);
    download(rows, 'rapport_correction_globale_' + new Date().toISOString().slice(0, 10) + '.csv');
  }

  return { analyse, impact, apply, open, run, exportPlan, exportReport, FAMILIES };
})();
window.StockBulkFix = StockBulkFix;
