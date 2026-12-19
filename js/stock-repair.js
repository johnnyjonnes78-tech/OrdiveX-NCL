// Rapprochement de la copie locale. Aucun appel réseau ni création d'opération.
// Les seuls ajouts admis viennent d'une sauvegarde vérifiée de la même pharmacie.
const StockRepair = (() => {
  const tables = ['products','stock','lots','movements'];
  const stores = [...tables,'settings','syncQueue'];
  const plans = new WeakMap();
  const pidOf = (table,row) => table === 'products' ? row.id : row.productId;
  const validId = n => Number.isSafeInteger(n) && n > 0;
  const validQty = n => Number.isSafeInteger(n) && n >= 0 && n <= 2147483647;
  const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  const clean = row => row._synced === true && !row._stockOp && !row._stockConflict && !row._pendingDecrease;
  const allowed = () => !!DB.AppState.currentUser && Auth.can('stock_adjust');
  const busy = () => _restoreInProgress || _syncInProgress || _isPulling;
  const changed = () => new Error('Données modifiées depuis le contrôle. Relancez la vérification.');
  const empty = () => ({products:[],stock:[],lots:[],movements:[]});

  function groups(data, selected) {
    const map = new Map();
    for (const table of tables) for (const row of data[table]) {
      const id = pidOf(table,row);
      if (selected && !selected.has(id)) continue;
      if (!map.has(id)) map.set(id,empty());
      map.get(id)[table].push(row);
    }
    return map;
  }

  function physicalTotal(rows) {
    let total = 0;
    for (const lot of rows) {
      if (!validQty(lot.quantity)) return null;
      if (StockLedger.physical(lot)) total += lot.quantity;
      else if (lot.quantity > 0) return null;
    }
    return validQty(total) ? total : null;
  }

  function checkHistory(group) {
    const index = new Map(group.movements.map(m=>[m.id,m]));
    for (const m of group.movements) {
      if (!Number.isSafeInteger(m.quantity)) return false;
      if (m.stockBefore == null && m.stockAfter == null && m.previousMovementId == null) continue;
      if (!validQty(m.stockBefore) || !validQty(m.stockAfter) || m.stockBefore + m.quantity !== m.stockAfter) return false;
      if (m.previousMovementId != null) {
        const prev = index.get(m.previousMovementId);
        if (!prev || prev === m || prev.stockAfter !== m.stockBefore) return false;
      }
    }
    const balance = group.stock[0];
    if (balance?.lastMovementId != null) {
      const head = index.get(balance.lastMovementId);
      if (!head || !validQty(head.stockAfter) || head.stockAfter !== balance.quantity) return false;
    }
    return true;
  }

  // La baisse a déjà été reçue du serveur mais attendait sa justification.
  // Exiger aussi les lots à jour et une chaîne continue depuis le solde local.
  function justified(group) {
    const old = group.stock[0], next = old?._pendingDecrease;
    if (old?._stockConflict !== 'waiting' || !next || !clean(next) ||
        !validQty(next.quantity) || !validQty(old.quantity) || next.quantity >= old.quantity ||
        old.id !== next.id || old.productId !== next.productId ||
        !validId(next.lastMovementId) || !Number.isSafeInteger(next._updatedAt) ||
        next._updatedAt <= StockLedger.version(old) || !group.lots.length ||
        physicalTotal(group.lots) !== next.quantity ||
        !checkHistory({...group,stock:[next]})) return false;
    const index = new Map(group.movements.map(m=>[m.id,m]));
    let id = next.lastMovementId, after = next.quantity;
    const seen = new Set();
    while (id !== old.lastMovementId && id != null) {
      const move = index.get(id);
      if (seen.has(id) || !move || !move.quantity || move.stockAfter !== after ||
          (!seen.size && Date.parse(move.date) !== next._updatedAt)) return false;
      seen.add(id);
      after = move.stockBefore;
      id = move.previousMovementId;
    }
    return seen.size > 0 && (id ?? null) === (old.lastMovementId ?? null) && after === old.quantity &&
      !group.movements.some(m=>!seen.has(m.id) && m.quantity && Date.parse(m.date) > StockLedger.version(old));
  }

  function issue(group) {
    const product = group.products[0], stock = group.stock[0];
    if (!product) return 'Fiche absente. Retrouver le code produit d’origine.';
    if (tables.some(t=>group[t].some(r=>r._stockConflict))) return 'Conflit de synchronisation à vérifier.';
    if (!stock && (group.lots.length || group.movements.length)) return 'Solde absent. Contrôler les réceptions et sorties.';
    if (stock && (!validQty(stock.quantity) || group.stock.length !== 1)) return 'Solde invalide ou en double.';
    if (stock?.quantity > 0 && !group.lots.some(StockLedger.physical)) return 'Lot physique absent. Vérifier le numéro et la quantité.';
    if (stock && group.lots.length && physicalTotal(group.lots) !== stock.quantity) return 'Solde et lots différents. Compter les lots.';
    if (!checkHistory(group)) return 'Historique à vérifier avec les pièces de stock.';
    return '';
  }

  // Une ancienne copie seule ne justifie jamais un retour à une quantité antérieure.
  // Les références et versions présentes doivent correspondre, champ par champ.
  function fromCopy(current, saved, codes) {
    if (!saved || saved.products.length !== 1 || saved.stock.length !== 1 || issue(saved) ||
        !saved.lots.length || !saved.movements.length ||
        tables.some(t=>saved[t].some(row=>!clean(row) || !validId(row.id)))) return null;
    const p = saved.products[0], s = saved.stock[0];
    if (!p.code || !p.name || p.status === 'inactive' || !validQty(s.quantity)) return null;
    if (!current.products.length) {
      if (!Auth.can('products_create') || codes.has(StockLedger.key(p.code)) || !equal(current.stock,saved.stock) ||
          !equal(current.lots,saved.lots) || !equal(current.movements,saved.movements)) return null;
      return {label:'Restaurer la fiche d’origine',writes:[['products','add',p]]};
    }
    if (!equal(current.products,saved.products)) return null;
    const head = saved.movements.find(m=>m.id === s.lastMovementId);
    if (!head || head.stockAfter !== s.quantity || !validQty(head.stockBefore) ||
        Date.parse(head.date) !== StockLedger.version(s)) return null;
    const sameBalance = equal(current.stock,saved.stock);
    const sameLots = equal(current.lots,saved.lots);
    const sameHistory = equal(current.movements,saved.movements);
    if (sameLots && sameHistory && !sameBalance && s.quantity > 0) {
      const old = current.stock[0];
      if (!old) return {label:'Restaurer le solde justifié',writes:[['stock','add',s]]};
      if (!validQty(old.quantity) || old.quantity > s.quantity ||
          !equal({...old,quantity:s.quantity,lastMovementId:s.lastMovementId},s)) return null;
      return {label:old.quantity === s.quantity ? 'Rétablir le lien du dernier mouvement' : 'Rétablir le solde justifié',writes:[['stock','put',s]]};
    }
    if (!sameBalance || sameLots === sameHistory) return null;
    const table = sameLots ? 'movements' : 'lots';
    const source = new Map(saved[table].map(row=>[row.id,row]));
    const writes = [];
    for (const row of current[table]) {
      const original = source.get(row.id);
      if (!original) return null;
      if (!equal(original,row)) {
        // Seul un déficit sur la même version du lot peut être restauré.
        if (table !== 'lots' || !validQty(row.quantity) || row.quantity >= original.quantity ||
            !StockLedger.physical(original) || !equal({...row,quantity:original.quantity},original)) return null;
        writes.push([table,'put',original]);
      }
      source.delete(row.id);
    }
    for (const row of source.values()) writes.push([table,'add',row]);
    if (!writes.length) return null;
    return {label:table === 'lots' ? 'Rétablir les lots justifiés' : 'Restaurer les mouvements manquants',writes};
  }

  async function trustedCopy(copy,scope) {
    return !!scope && copy?.format === 'ordivex-sha256-v1' &&
      Array.isArray(copy.data?.settings) && accountScope(copy.data.settings) === scope &&
      tables.every(t=>Array.isArray(copy.data[t])) &&
      copy.checksum === await backupFingerprint(copy.data);
  }

  async function preview() {
    if (!allowed()) throw new Error('Droit d’ajustement du stock requis.');
    const user = DB.AppState.currentUser;
    const data = await DB.readSnapshot(stores);
    const scope = accountScope(data.settings);
    const byId = groups(data);
    const issues = new Map();
    for (const [id,group] of byId) {
      const reason = issue(group);
      if (reason) issues.set(id,reason);
    }
    const codes = new Set(data.products.map(p=>StockLedger.key(p.code)));
    const changes = new Map(), rows = [];
    const pending = hasPending(data.syncQueue);
    const suggestions = new Map(), hashes = new Set();
    async function consider(backup) {
      if (!backup || hashes.has(backup.checksum) || !await trustedCopy(backup,scope) ||
          !Array.isArray(backup.data.syncQueue) || hasPending(backup.data.syncQueue)) return;
      hashes.add(backup.checksum);
      for (const [id,saved] of groups(backup.data,issues)) {
        const fix = fromCopy(byId.get(id),saved,codes);
        if (!fix) continue;
        // Deux versions incompatibles ne se départagent jamais par leur date seule.
        if (!suggestions.has(id)) suggestions.set(id,fix);
        else if (!equal(suggestions.get(id),fix)) suggestions.set(id,null);
      }
    }
    if (issues.size && scope && !pending) {
      await consider(await localSnapshot('latest/'+scope));
      // Les copies quotidiennes peuvent précéder une anomalie déjà présente
      // dans la dernière sauvegarde automatique. Elles restent sur ce poste.
      let keys = [];
      try {
        keys = Object.keys(localStorage).filter(k=>/^pharma_auto_backup_\d{4}-\d{2}-\d{2}$/.test(k)).sort().slice(-7);
      } catch { /* Les copies quotidiennes sont facultatives. */ }
      for (const key of keys) {
        let backup;
        try { backup = JSON.parse(localStorage.getItem(key)); } catch { continue; }
        await consider(backup);
      }
    }
    for (const [id,reason] of issues) {
      const group = byId.get(id), p = group.products[0], stock = group.stock[0];
      const waiting = stock?._stockConflict === 'waiting';
      const unsafe = !validId(id) || group.stock.length > 1 || p?.status === 'inactive' ||
        tables.some(t=>group[t].some(r=>!validId(r.id) || (waiting && r === stock ?
          r._synced !== true || r._stockOp : !clean(r))));
      let fix;
      if (!unsafe && !pending && scope) {
        if (waiting && p && justified(group)) {
          fix = {label:'Valider la baisse justifiée par les mouvements',writes:[['stock','put',stock._pendingDecrease]]};
        } else if (!waiting) fix = suggestions.get(id);
      }
      if (fix) changes.set(id,{before:JSON.stringify(group),writes:fix.writes});
      const finalStock = fix?.writes.find(w=>w[0]==='stock')?.[2]?.quantity;
      rows.push({id,name:p?.name || fix?.writes.find(w=>w[0]==='products')?.[2]?.name || 'Fiche absente',
        quantity:stock?.quantity, lots:physicalTotal(group.lots), target:finalStock ?? stock?.quantity,
        action:fix?.label || reason, repairable:!!fix});
    }
    if (!allowed() || DB.AppState.currentUser!==user) throw changed();
    const result = {rows,count:changes.size,pending,hasCopy:hashes.size>0};
    plans.set(result,{changes,user,scope});
    return result;
  }

  function hasPending(queue) {
    return queue.some(op=>op.status==='stock_pending' ||
      (op.status==='pending' && op.type==='delete' && tables.includes(op.storeName)));
  }

  async function apply(preview) {
    const plan = plans.get(preview);
    if (!plan || !plan.changes.size || !allowed() || plan.user !== DB.AppState.currentUser) throw changed();
    plans.delete(preview);
    if (busy()) throw new Error('Une synchronisation ou restauration est en cours. Réessayez après sa fin.');
    const {scope,changes,user} = plan;
    const copy = await buildBackup();
    if (!scope || accountScope(copy.data.settings)!==scope || hasPending(copy.data.syncQueue)) throw changed();
    const current = groups(copy.data,changes);
    for (const [id,entry] of changes) {
      if (JSON.stringify(current.get(id)) !== entry.before) throw changed();
    }
    // La copie de sécurité est indépendante de la sauvegarde périodique.
    const key = 'before-repair/'+scope;
    copy.repair = {date:copy.exportedAt,userId:user.id,productIds:[...changes.keys()]};
    await localSnapshot(key,copy);
    const saved = await localSnapshot(key);
    if (!copy.checksum || saved?.checksum !== copy.checksum || !await trustedCopy(saved,scope)) {
      throw new Error('Sauvegarde de sécurité non vérifiée. Aucune correction effectuée.');
    }
    if (busy() || !allowed() || user !== DB.AppState.currentUser) throw changed();
    // Relire les quatre ensembles de chaque produit dans la transaction d'écriture.
    // Une autre caisse, un autre onglet ou une restauration invalident le lot entier.
    await new Promise((resolve,reject)=>{
      const tx = db.transaction(stores,'readwrite',{durability:'strict'});
      const store = name=>tx.objectStore(name);
      const read = new Map();
      let error;
      tx.onabort = ()=>reject(error || new Error('Correction annulée. Vérifiez le stockage et les identifiants.'));
      tx.oncomplete = resolve;
      const config = store('settings').getAll();
      for (const id of changes.keys()) {
        read.set(id,{
          products:store('products').getAll(id),
          stock:store('stock').index('productId').getAll(id),
          lots:store('lots').index('productId').getAll(id),
          movements:store('movements').index('productId').getAll(id)
        });
      }
      const queue = store('syncQueue').getAll();
      queue.onsuccess = ()=>{
        try {
          if (busy() || !allowed() || user !== DB.AppState.currentUser || hasPending(queue.result) ||
              accountScope(config.result)!==scope) throw changed();
          for (const [id,requests] of read) {
            const rows = Object.fromEntries(tables.map(t=>[t,requests[t].result]));
            if (JSON.stringify(rows)!==changes.get(id).before) throw changed();
          }
          for (const {writes} of changes.values()) for (const [table,method,row] of writes) {
            if (table === 'products' && !Auth.can('products_create')) throw changed();
            store(table)[method](row);
          }
        } catch (err) { error = err; tx.abort(); }
      };
    });
    for (const table of tables) { _invalidateCache(table); _notifyUIChange(table); }
    return changes.size;
  }

  function exportReview(rows) {
    if (!Auth.can('stock_export') || !allowed()) return;
    const lines = [['Identifiant produit','Solde','Total physique des lots','Contrôle à faire','Code produit vérifié','Comptage','Justificatif']];
    for (const row of rows) if (!row.repairable) {
      lines.push([validId(row.id)?row.id:'Inconnu',validQty(row.quantity)?row.quantity:'À vérifier',row.lots??'À vérifier',row.action,'','','']);
    }
    const url = URL.createObjectURL(new Blob(['\uFEFF',lines.map(c=>c.join(';')).join('\r\n')],{type:'text/csv;charset=utf-8'}));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'stock-a-verifier.csv';
    a.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }

  async function downloadSafetyCopy() {
    const current = DB.AppState.currentUser;
    if (current?.role !== 'admin' || !Auth.can('settings_backup')) throw new Error('Accès réservé à l’administrateur.');
    const scope = accountScope((await DB.readSnapshot(['settings'])).settings);
    const copy = await localSnapshot('before-repair/'+scope);
    if (!copy?.repair || !await trustedCopy(copy,scope) || current !== DB.AppState.currentUser) {
      throw new Error('Aucune copie de sécurité vérifiée pour cette pharmacie.');
    }
    const a = document.createElement('a');
    const url = URL.createObjectURL(new Blob([JSON.stringify(copy)],{type:'application/json'}));
    a.href = url;
    a.download = 'OrdiveX_avant_correction_'+copy.exportedAt.replace(/[:.]/g,'-')+'.json';
    a.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }

  async function open(button) {
    if (button?.disabled) return;
    if (button) button.disabled = true;
    try {
      const report = await preview();
      const remaining = report.rows.length-report.count;
      const modal = UI.modal('Corriger les écarts de stock', `
        <p><strong>${report.count} à corriger</strong> · ${remaining} à vérifier manuellement</p>
        <p style="margin:10px 0">${report.pending ? 'Des opérations de stock sont en attente. Terminez leur synchronisation avant toute correction.' :
          !report.rows.length ? 'Les soldes, les lots et les liens contrôlés concordent.' :
          'Les références sans preuve restent intactes. Les quantités des soldes et des lots ne s’additionnent pas.'}</p>
        <p style="font-size:13px;margin-bottom:10px">${report.hasCopy ? 'Sauvegarde locale de référence vérifiée.' : 'Aucune sauvegarde de référence vérifiée pour ce contrôle.'}
          ${report.count ? 'Une copie de sécurité sera vérifiée avant la correction. Seule cette caisse sera modifiée.' : ''}</p>
        ${DB.AppState.currentUser.role==='admin' && Auth.can('settings_backup') ? '<button class="btn btn-sm btn-secondary" id="repair-backup" hidden>Télécharger la copie avant correction</button>' : ''}
        <div id="repair-list" style="overflow:auto;max-height:42vh"></div>
        <p id="repair-feedback" role="status" style="margin-top:10px"></p>`, {
        size:'large', footer:`
          ${remaining && Auth.can('stock_export') ? '<button class="btn btn-secondary" id="repair-export">Exporter les cas à vérifier</button>' : ''}
          <button class="btn btn-secondary" id="repair-close">Fermer</button>
          <button class="btn btn-primary" id="repair-apply" ${report.count?'':'disabled'}>Tout corriger (${report.count})</button>`
      });
      const list = modal.querySelector('#repair-list');
      if (report.rows.length) {
        list.innerHTML = '<table><thead><tr><th>Produit</th><th>Solde</th><th>Lots</th><th>Après</th><th>Décision</th></tr></thead><tbody></tbody></table>';
        const body = list.querySelector('tbody');
        const ordered = [...report.rows].sort((a,b)=>Number(b.repairable)-Number(a.repairable));
        let offset = 0;
        const more = document.createElement('button');
        more.className = 'btn btn-secondary';
        list.appendChild(more);
        more.onclick = ()=>{
          for (const item of ordered.slice(offset,offset+50)) {
            const tr = body.insertRow();
            if (item.repairable) tr.className = 'text-success';
            const name = item.name + ' · ' + (validId(item.id)?item.id:'ID inconnu');
            for (const value of [name,item.quantity??'Absent',item.lots??'Invalide',item.repairable?item.target:'Inchangé',item.action]) {
              tr.insertCell().textContent = value;
            }
          }
          offset += 50;
          more.hidden = offset >= ordered.length;
          more.textContent = 'Afficher la suite (' + Math.max(0,ordered.length-offset) + ')';
        };
        more.click();
      }
      modal.querySelector('#repair-export')?.addEventListener('click',()=>exportReview(report.rows));
      modal.querySelector('#repair-close').onclick = ()=>modal.remove();
      const run = modal.querySelector('#repair-apply');
      const feedback = modal.querySelector('#repair-feedback');
      const backupButton = modal.querySelector('#repair-backup');
      if (backupButton) {
        const scope = plans.get(report).scope;
        localSnapshot('before-repair/'+scope).then(copy=>{
          if (copy?.repair) backupButton.hidden = false;
        }).catch(()=>{});
        backupButton.onclick = ()=>downloadSafetyCopy().catch(err=>{ feedback.textContent = err.message; });
      }
      run.onclick = async()=>{
        if (run.disabled) return;
        run.disabled = true;
        modal.querySelector('#repair-close').disabled = true;
        modal.querySelector('#modal-close-btn').disabled = true;
        feedback.textContent = 'Vérification de la sauvegarde et des quantités…';
        let done;
        try { done = await apply(report); }
        catch (error) {
          modal.querySelector('#repair-close').disabled = false;
          modal.querySelector('#modal-close-btn').disabled = false;
          feedback.textContent = error.message;
          return;
        }
        modal.remove();
        UI.toast(done+' référence(s) corrigée(s) sur cette caisse. '+remaining+' à vérifier.', 'success',8000);
        await window._softRefreshStock?.();
      };
    } catch (err) { UI.toast(err.message,'error'); }
    finally { if (button) button.disabled = false; }
  }

  return {preview,apply,open};
})();
window.StockRepair = StockRepair;
