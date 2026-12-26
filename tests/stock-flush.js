// Servi uniquement par stock-browser.cjs --flush sur une origine jetable.
// Vérifie qu'une file de stock bloquée n'immobilise plus ni les autres tables
// ni les autres produits — la cause du « la donnée est restée sur la caisse A ».
//
// Rappel vérifié dans le navigateur : « products » est une table protégée, donc
// créer une fiche produit est DÉJÀ une opération de stock. Une fiche suivie
// d'une réception produit donc deux opérations, toutes deux sur le même
// produit — c'est ce qui rend le test de l'ordonnancement significatif.
(async () => {
  if (location.hostname !== '127.0.0.1' || !window.failures) return;
  const passed = [];
  const check = (ok, label) => {
    if (!ok) throw new Error(label);
    passed.push(label);
  };

  // ── Faux client Supabase pilotable ──────────────────────────────────────
  // _withTimeout appelle .abortSignal() sur la requête : le thenable doit la
  // porter, sinon rien de ce qui suit ne reflète le vrai chemin de code.
  function thenable(result) {
    return {
      abortSignal() { return this; },
      then(resolve, reject) { return Promise.resolve(result).then(resolve, reject); },
    };
  }
  // Accusé de réception conforme à ce que contrôle StockSync.acknowledge :
  // un reçu incomplet serait rejeté et fausserait tous les comptages.
  const ack = op => ({
    id: op.id,
    rows: op.changes.map(c => ({
      id: c.row.id,
      productId: c.row.productId,
      quantity: c.row.quantity,
      updatedAt: Number.isSafeInteger(c.row.updatedAt) && c.row.updatedAt > 0 ? c.row.updatedAt : Date.now(),
    })),
  });
  function fakeClient(onApply) {
    const pushed = [];
    const applied = [];
    return {
      pushed, applied,
      rpc(name, args) {
        if (name === 'ordivex_terminal_status') {
          return thenable({ data: { uid: 'test', allowed: true, enforced: false }, error: null });
        }
        if (name === 'ordivex_stock_apply') {
          applied.push(args.p_op);
          return thenable(onApply(args.p_op));
        }
        return thenable({ data: null, error: { message: 'Fonction inconnue', code: 'PGRST202' } });
      },
      from(table) {
        return {
          upsert() { pushed.push(table); return thenable({ data: null, error: null }); },
          select() { return { in: () => thenable({ data: [], error: null }), eq: () => thenable({ data: [], error: null }) }; },
          delete() { return { eq: () => thenable({ data: null, error: null }) }; },
        };
      },
      auth: { getSession: async () => ({ data: { session: { user: { id: 'test' } } } }) },
    };
  }

  const queued = async () => (await StockSync.pendingOperations()).length;
  const make = code => DB.dbAdd('products', { code, name: code, status: 'active', salePrice: 10 });
  const receipt = (pid, n) => StockLedger.commit([pid], ctx =>
    ctx.receive(pid, n, { expiryDate: '2031-01-01' }, { subType: 'PURCHASE' }));
  // Produits visés par une opération, vus depuis le test.
  const touches = (op, pid) => op.changes.some(c => (c.row?.productId ?? c.row?.id) === pid);

  // Un blocage du stock reste signalé par une exception — mais seulement
  // APRÈS l'envoi des autres tables (queue.js s'appuie dessus pour ne pas
  // épuiser leurs tentatives). On capture donc le résultat et l'erreur.
  async function sync(client) {
    _supabaseInstance = client;
    _lastSessionCheck = Date.now();
    DB.AppState._confirmedOffline = false;
    try { return { ok: await DB._internalSyncToSupabase(true), error: null }; }
    catch (error) { return { ok: false, error }; }
  }

  try {
    await DB.initDB();
    DB.AppState.currentUser = { id: 1, role: 'admin', name: 'TEST' };
    // Le projet est inscrit dans chaque opération à sa création : configurer
    // avant de produire la moindre écriture de stock.
    await DB.configureSupabase('https://fictive.supabase.co', 'test');
    window.NM.isOnline = () => true;

    const pidA = await make('FLUSH_A');
    await receipt(pidA, 5);
    await DB.dbPut('patients', { id: 7001, name: 'Patient test', phone: '600' });
    check(await queued() === 2, 'Deux opérations de stock en file sur le produit A');

    // ════════════════════════════════════════════════════════════════════
    // 1. Pharmacie neuve : ordivex_stock_apply absente
    //    C'est exactement le blocage constaté en production. Avant, l'envoi
    //    entier avortait ici et le patient ne partait jamais.
    // ════════════════════════════════════════════════════════════════════
    const missing = fakeClient(() => ({
      data: null,
      error: { message: 'Could not find the function public.ordivex_stock_apply(p_op) in the schema cache', code: 'PGRST202' },
    }));
    const r1 = await sync(missing);
    check(missing.applied.length === 1, 'Fonction absente : la file s’arrête sans insister');
    check(/Could not find the function/.test(r1.error?.message || ''),
      'Fonction absente : le blocage reste signalé à l’appelant');
    check(missing.pushed.includes('patients'),
      'Fonction de stock absente : les patients partent quand même');
    check(await queued() === 2, 'Aucune opération de stock perdue');

    // ════════════════════════════════════════════════════════════════════
    // 2. Un produit refusé n’immobilise pas les autres, et sa propre chaîne
    //    reste ordonnée.
    // ════════════════════════════════════════════════════════════════════
    const pidB = await make('FLUSH_B');
    check(await queued() === 3, 'Trois opérations : deux sur A, une sur B');

    const partiel = fakeClient(op => touches(op, pidA)
      ? { data: null, error: { message: 'Stock insuffisant (' + pidA + ')' } }
      : { data: ack(op), error: null });
    const r2 = await sync(partiel);
    check(partiel.applied.length === 2,
      'Deux tentatives seulement : A refusé, A suivant sauté, B envoyé');
    check(partiel.applied.filter(op => touches(op, pidA)).length === 1,
      'Même produit : la suite de la chaîne n’est pas envoyée après un échec');
    check(partiel.applied.some(op => touches(op, pidB)),
      'Produit sain envoyé malgré le refus du précédent');
    check(await queued() === 2, 'Seules les deux opérations du produit en conflit restent');
    check(/Stock insuffisant/.test(r2.error?.message || ''),
      'Le refus du produit en conflit reste visible après l’envoi des autres');

    // ════════════════════════════════════════════════════════════════════
    // 3. Coupure réseau : arrêt immédiat, pas 30 s par opération
    // ════════════════════════════════════════════════════════════════════
    // Une coupure doit remonter en exception : c'est ainsi que NetworkManager
    // bascule hors-ligne et programme sa reprise. Elle ne doit pas pour autant
    // faire défiler toute la file à 30 s par opération.
    const coupure = fakeClient(() => ({ data: null, error: { message: 'timeout', code: 'TIMEOUT' } }));
    const started = Date.now();
    const r3 = await sync(coupure);
    check(/timeout/i.test(r3.error?.message || ''),
      'Coupure : l’envoi remonte l’erreur pour la bascule hors-ligne');
    check(coupure.applied.length === 1, 'Coupure : la file s’arrête à la première opération');
    check(Date.now() - started < 5000, 'Coupure : aucune attente cumulée');
    check(await queued() === 2, 'Coupure : aucune opération perdue');

    // ════════════════════════════════════════════════════════════════════
    // 4. Retour à la normale : la file se vide entièrement
    // ════════════════════════════════════════════════════════════════════
    const rétabli = fakeClient(op => ({ data: ack(op), error: null }));
    const r4 = await sync(rétabli);
    check(rétabli.applied.length === 2, 'Rétablissement : les deux opérations sont renvoyées');
    check(await queued() === 0, 'Rétablissement : la file de stock est vidée');
    check(r4.ok === true && !r4.error, 'Rétablissement : synchronisation complète');

    // ════════════════════════════════════════════════════════════════════
    // 5. LE SYMPTÔME DU TERRAIN : un médicament créé derrière une opération
    //    coincée doit partir quand même.
    //    Avant le correctif, une pause de refus produit (60 s) sortait de
    //    TOUTE la boucle : le médicament créé ensuite restait indéfiniment
    //    local, quelle que soit la qualité de la connexion.
    // ════════════════════════════════════════════════════════════════════
    const pidBloque = await make('FLUSH_BLOQUE');
    // Reproduire un refus produit fraîchement enregistré sur cette opération,
    // comme le fait rememberRefusal après un refus du serveur.
    const marquage = db.transaction('syncQueue', 'readwrite');
    const fileStore = marquage.objectStore('syncQueue');
    await new Promise((resolve, reject) => {
      const lecture = fileStore.index('status').getAll('stock_pending');
      lecture.onsuccess = () => {
        const cible = lecture.result[0];
        cible.productRefusal = { at: Date.now() };
        fileStore.put(cible);
      };
      marquage.oncomplete = resolve;
      marquage.onabort = () => reject(marquage.error);
    });

    // Le nouveau médicament est créé APRÈS, donc derrière dans la file.
    const pidNouveau = await make('FLUSH_NOUVEAU');
    check(await queued() === 2, 'Une opération en pause, un nouveau médicament derrière elle');

    // Synchronisation AUTOMATIQUE : c'est le seul mode où la pause s'applique.
    const auto = fakeClient(op => ({ data: ack(op), error: null }));
    _supabaseInstance = auto;
    _lastSessionCheck = Date.now();
    DB.AppState._confirmedOffline = false;
    try { await DB._internalSyncToSupabase(false); } catch (e) { /* la pause reste signalée */ }

    check(!auto.applied.some(op => touches(op, pidBloque)),
      'L’opération en pause n’est pas renvoyée avant son délai');
    check(auto.applied.some(op => touches(op, pidNouveau)),
      'Le nouveau médicament part malgré l’opération coincée devant lui');
    check(await queued() === 1, 'Seule l’opération en pause reste en file');

  } catch (error) { failures.push(String(error.stack || error)); }
  await fetch('/results', { method: 'POST', body: JSON.stringify({ passed, failures }) });
})();
