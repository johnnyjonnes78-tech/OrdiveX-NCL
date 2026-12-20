// Correction globale des incohérences. Quantités et identifiants fictifs.
// L'invariant central : avec la règle « préserver », le total des unités
// enregistrées ne doit jamais diminuer.
(async () => {
  const passed = [];
  const check = (ok, label) => { if (!ok) throw Error(label); passed.push(label); };
  async function rejected(fn, label) { try { await fn(); } catch { check(true, label); return; } throw Error(label); }
  const stores = ['products', 'stock', 'lots', 'movements', 'syncQueue', 'settings'];
  const snapshot = () => DB.readSnapshot(stores);

  const product = id => ({ id, name: 'Produit ' + id, code: 'P' + id, status: 'active', _synced: true, _updatedAt: 100 });
  const balance = (id, quantity) => ({ id: 2 ** 52 + id, productId: id, quantity, reservedQuantity: 0, _synced: true, _updatedAt: 100 });
  const lot = (lid, id, quantity, extra) => ({ id: lid, productId: id, quantity, status: 'active', location: 'rayon', _synced: true, _updatedAt: 100, ...extra });

  function edit(fn) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(stores, 'readwrite');
      tx.onabort = () => reject(tx.error);
      tx.oncomplete = resolve;
      fn((name, row) => tx.objectStore(name).put(row), (name, id) => tx.objectStore(name).delete(id));
    });
  }

  try {
    await DB.initDB();
    DB.AppState.currentUser = { id: 1, role: 'admin', name: 'Test' };
    await DB.configureSupabase('https://sandbox.supabase.co', 'fictive');
    UI.toast = () => {};

    // ── Jeu d'essai, un cas par famille ──────────────────────────────────
    await edit(put => {
      // 1 : solde 50, aucun lot            → noLot
      put('products', product(1)); put('stock', balance(1, 50));
      // 2 : solde 100, lots 60             → mismatch, écart positif
      put('products', product(2)); put('stock', balance(2, 100)); put('lots', lot(2002, 2, 60));
      // 3 : solde 60, lots 100             → mismatch, écart négatif
      put('products', product(3)); put('stock', balance(3, 60)); put('lots', lot(3003, 3, 100));
      // 4 : aucun solde, aucun lot         → uninitialized
      put('products', product(4));
      // 5 : lots 30, aucun solde           → missingBalance
      put('products', product(5)); put('lots', lot(5005, 5, 30));
      // 6 : solde et lot sans fiche        → noSheet
      put('stock', balance(6, 25)); put('lots', lot(6006, 6, 25));
      // 7 : lot négatif                    → exclu (invalide)
      put('products', product(7)); put('stock', balance(7, 10)); put('lots', lot(7007, 7, -5));
      // 8 : cohérent                       → jamais touché
      put('products', product(8)); put('stock', balance(8, 40)); put('lots', lot(8008, 8, 40));
    });

    const totalUnits = async () => {
      const s = await snapshot();
      return s.stock.reduce((n, r) => n + (Number.isSafeInteger(r.quantity) && r.quantity > 0 ? r.quantity : 0), 0);
    };
    const unitsBefore = await totalUnits();

    // ── Analyse ──────────────────────────────────────────────────────────
    const { plan, excluded } = await StockBulkFix.analyse();
    const ids = f => plan[f].map(e => e.id).sort();
    check(String(ids('noLot')) === '1', 'Solde sans lot detecte');
    check(String(ids('mismatch')) === '2,3', 'Ecarts solde/lots detectes');
    check(String(ids('uninitialized')) === '4', 'Produit sans stock initial detecte');
    // StockLedger refuse toute ecriture quand des lots existent sans solde :
    // le cas doit etre signale, jamais corrige en silence.
    check(excluded.missingBalance.some(e => e.id === 5), 'Lots sans solde ecartes du traitement global');
    check(String(ids('noSheet')) === '6', 'Reference sans fiche detectee');
    check(excluded.invalid.some(e => e.id === 7), 'Lot invalide ecarte du traitement global');
    check(!Object.values(plan).some(l => l.some(e => e.id === 8)), 'Produit coherent jamais touche');

    // ── Chiffrage annoncé ────────────────────────────────────────────────
    check(StockBulkFix.impact(plan, 'preserve').destroyed === 0, 'Regle preserver : aucune unite annoncee comme effacee');
    check(StockBulkFix.impact(plan, 'lots').destroyed === 40, 'Regle aligner : les 40 unites non couvertes sont annoncees');

    // ── Garde-fous ───────────────────────────────────────────────────────
    await rejected(() => StockBulkFix.apply({ families: ['noLot'], policy: 'preserve', note: '' }, plan),
      'Justification obligatoire');
    DB.AppState.currentUser = { id: 2, role: 'pharmacien', name: 'Autre' };
    await rejected(() => StockBulkFix.apply({ families: ['noLot'], policy: 'preserve', note: 'x' }, plan),
      'Correction globale refusee hors administrateur');
    DB.AppState.currentUser = { id: 1, role: 'admin', name: 'Test' };

    // ── Application, règle « préserver » ─────────────────────────────────
    const report = await StockBulkFix.apply(
      { families: ['noLot', 'mismatch', 'uninitialized', 'noSheet'], policy: 'preserve', note: 'Regularisation globale de test' },
      plan);
    check(report.failed.length === 0, 'Aucun echec sur le jeu d essai : ' + JSON.stringify(report.failed));
    check(report.ok.length === 5, 'Cinq produits corriges');

    const after = await snapshot();
    const qty = id => after.stock.find(s => s.productId === id)?.quantity;
    const lotSum = id => after.lots.filter(l => l.productId === id)
      .reduce((n, l) => n + (l.quantity > 0 ? l.quantity : 0), 0);

    check(qty(1) === 50 && lotSum(1) === 50, 'Solde sans lot : lot cree, solde inchange');
    check(qty(2) === 100 && lotSum(2) === 100, 'Ecart positif : les 40 unites sont conservees, pas effacees');
    check(qty(3) === 100 && lotSum(3) === 100, 'Ecart negatif : le solde rejoint les lots, rien n est perdu');
    check(qty(4) === 0, 'Stock initial a zero cree');
    check(qty(5) === undefined && lotSum(5) === 30, 'Lots sans solde laisses strictement intacts');
    check(after.products.some(p => p.id === 6) && qty(6) === 25 && lotSum(6) === 25,
      'Fiche creee sans toucher au solde ni aux lots');
    check(qty(7) === 10 && lotSum(7) === 0, 'Produit a lot invalide laisse strictement intact');
    check(qty(8) === 40 && lotSum(8) === 40, 'Produit coherent laisse strictement intact');

    check(await totalUnits() >= unitsBefore, 'Aucune unite perdue avec la regle preserver');

    // Plus aucune incoherence residuelle sur les produits traites.
    const describe = StockLedger.stockIndex(after.stock, after.lots);
    const reste = after.products.filter(p => [1, 2, 3, 4, 6].includes(p.id))
      .filter(p => { const r = describe(p); return r.stockMismatch || r.noLot || r.uninitialized; });
    check(reste.length === 0, 'Aucune anomalie residuelle : ' + reste.map(p => p.id));

    // Un second passage ne doit plus rien trouver ni rien reecrire.
    const second = await StockBulkFix.analyse();
    check(Object.values(second.plan).every(l => !l.length), 'Deuxieme passage sans aucune correction a faire');
    check(second.excluded.missingBalance.some(e => e.id === 5), 'Le cas a verifier reste signale');

    // Les corrections doivent etre transmises comme toute operation de stock.
    check(after.syncQueue.some(r => r.status === 'stock_pending'), 'Corrections placees dans la file de synchronisation');

    // ── Règle « aligner », sur un cas neuf : la perte est assumée ────────
    await edit(put => {
      put('products', product(9)); put('stock', balance(9, 100)); put('lots', lot(9009, 9, 60));
    });
    const p2 = (await StockBulkFix.analyse()).plan;
    check(p2.mismatch.length === 1 && p2.mismatch[0].id === 9, 'Nouvel ecart detecte');
    const r2 = await StockBulkFix.apply({ families: ['mismatch'], policy: 'lots', note: 'Comptage physique' }, p2);
    check(r2.failed.length === 0, 'Alignement applique');
    const s2 = await DB.readSnapshot(stores);
    check(s2.stock.find(s => s.productId === 9).quantity === 60, 'Regle aligner : solde ramene aux lots comme annonce');
    // ── Tenue a l'echelle reelle ────────────────────────────────────────
    // Kolikoro compte 763 ecarts. On verifie que le traitement les absorbe
    // en bloc, sans echec et dans un delai supportable pour l'utilisateur.
    const N = 800, base = 10000;
    await edit(put => {
      for (let i = 0; i < N; i++) {
        const id = base + i;
        put('products', product(id));
        put('stock', balance(id, 10));           // solde 10, lots 25 : ecart
        put('lots', lot(900000 + i, id, 25));
      }
    });
    const planN = (await StockBulkFix.analyse()).plan;
    check(planN.mismatch.length === N, 'Les ' + N + ' ecarts sont tous detectes');
    let vus = 0, totalAnnonce = null, paquets = 0;
    const depart = Date.now();
    const rN = await StockBulkFix.apply(
      { families: ['mismatch'], policy: 'preserve', note: 'Charge' }, planN,
      (n, total) => { vus = n; totalAnnonce = total; paquets++; });
    check(totalAnnonce === N && paquets > 1, 'Progression rapportee par paquets sur le bon total');
    const duree = Date.now() - depart;
    check(rN.failed.length === 0, 'Aucun echec sur ' + N + ' produits : ' + JSON.stringify(rN.failed.slice(0, 3)));
    check(rN.ok.length === N, 'Les ' + N + ' produits sont corriges');
    check(vus === N, 'Progression remontee jusqu au dernier produit');
    check(duree < 45000, 'Traitement de ' + N + ' produits en ' + duree + ' ms');
    const sN = await DB.readSnapshot(['stock']);
    check(sN.stock.filter(s => s.productId >= base && s.quantity === 25).length === N,
      'Les ' + N + ' soldes rejoignent leurs lots');
  } catch (error) { failures.push(error.stack || error.message); }
  await fetch('/results', { method: 'POST', body: JSON.stringify({ passed, failures }) });
})();
