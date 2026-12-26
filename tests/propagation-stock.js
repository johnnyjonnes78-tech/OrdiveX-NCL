// Servi uniquement par stock-browser.cjs --propagation sur une origine jetable.
//
// LE SCÉNARIO SIGNALÉ, ET RIEN D'AUTRE :
//   « Un médicament créé sur la machine A ne se voit pas sur la machine B.
//     Même quand la connexion redevient bonne, la donnée reste locale. »
//
// On rejoue les deux moitiés du trajet :
//   A → serveur : ce que le poste A envoie réellement (file de stock)
//   serveur → B : ce que le poste B écrit réellement dans sa base locale
// et on vérifie que le PRODUIT puis sa QUANTITÉ arrivent bien.
(async () => {
  if (location.hostname !== '127.0.0.1' || !window.failures) return;
  const passed = [];
  const check = (ok, label) => {
    if (!ok) throw new Error(label);
    passed.push(label);
  };

  function thenable(result) {
    return {
      abortSignal() { return this; },
      then(resolve, reject) { return Promise.resolve(result).then(resolve, reject); },
    };
  }
  const ack = op => ({
    id: op.id,
    rows: op.changes.map(c => ({
      id: c.row.id, productId: c.row.productId, quantity: c.row.quantity,
      updatedAt: Number.isSafeInteger(c.row.updatedAt) && c.row.updatedAt > 0 ? c.row.updatedAt : Date.now(),
    })),
  });

  // Serveur simulé : ce que « Supabase » détient. Le pull lit ici.
  const serveur = { products: [], stock: [], lots: [], movements: [] };
  function clientPull() {
    return {
      rpc(name) {
        if (name === 'ordivex_terminal_status') {
          return thenable({ data: { uid: 'test', allowed: true, enforced: false }, error: null });
        }
        return thenable({ data: null, error: { message: 'Fonction inconnue', code: 'PGRST202' } });
      },
      from(table) {
        const rows = serveur[table] || [];
        return {
          select() { return this; },
          gte() { return this; },
          order() { return this; },
          range(from) { return thenable({ data: from === 0 ? rows : [], error: null }); },
          upsert() { return thenable({ data: null, error: null }); },
          delete() { return { eq: () => thenable({ data: null, error: null }) }; },
          abortSignal() { return this; },
          then(resolve) { return Promise.resolve({ data: rows, error: null }).then(resolve); },
        };
      },
      auth: { getSession: async () => ({ data: { session: { user: { id: 'test' } } } }) },
    };
  }

  const stockDe = async pid => (await DB.dbGetAll('stock', 'productId', pid))[0];

  try {
    await DB.initDB();
    DB.AppState.currentUser = { id: 1, role: 'admin', name: 'TEST' };
    await DB.configureSupabase('https://fictive.supabase.co', 'test');
    window.NM.isOnline = () => true;
    localStorage.removeItem('pharma_missing_tables');

    // ════════════════════════════════════════════════════════════════════
    // PARTIE 1 — POSTE A : le médicament part-il vraiment ?
    // ════════════════════════════════════════════════════════════════════
    const pid = await DB.dbAdd('products', {
      code: 'PROPAG1', name: 'Medicament A', status: 'active', salePrice: 1000,
    });
    await StockLedger.commit([pid], ctx =>
      ctx.receive(pid, 40, { expiryDate: '2031-01-01' }, { subType: 'PURCHASE' }));

    check((await stockDe(pid)).quantity === 40, 'Poste A : 40 unités enregistrées localement');

    // Le poste A envoie : on capture ce qui arrive au serveur.
    const recus = [];
    const clientA = {
      rpc(name, args) {
        if (name === 'ordivex_terminal_status') {
          return thenable({ data: { uid: 'test', allowed: true, enforced: false }, error: null });
        }
        if (name === 'ordivex_stock_apply') {
          recus.push(args.p_op);
          for (const c of args.p_op.changes) {
            const cible = serveur[c.table];
            if (!cible) continue;
            const i = cible.findIndex(r => r.id === c.row.id);
            const ligne = { ...c.row, updatedAt: c.row.updatedAt || Date.now() };
            if (i >= 0) cible[i] = ligne; else cible.push(ligne);
          }
          return thenable({ data: ack(args.p_op), error: null });
        }
        return thenable({ data: null, error: { message: 'Fonction inconnue', code: 'PGRST202' } });
      },
      from: clientPull().from,
      auth: { getSession: async () => ({ data: { session: { user: { id: 'test' } } } }) },
    };

    _supabaseInstance = clientA;
    _lastSessionCheck = Date.now();
    DB.AppState._confirmedOffline = false;
    await DB._internalSyncToSupabase(true);

    check(recus.length >= 1, 'Poste A : la file de stock a bien été envoyée');
    check((await StockSync.pendingOperations()).length === 0, 'Poste A : la file est vidée');
    const ficheServeur = serveur.products.find(p => p.id === pid);
    check(!!ficheServeur && ficheServeur.code === 'PROPAG1',
      'Le médicament est arrivé sur le serveur');
    const soldeServeur = serveur.stock.find(s => s.productId === pid);
    check(!!soldeServeur && soldeServeur.quantity === 40,
      'La quantité 40 est arrivée sur le serveur');
    check(Number.isSafeInteger(ficheServeur.updatedAt) && ficheServeur.updatedAt > 0,
      'La fiche porte un updatedAt exploitable par le pull des autres postes');

    // ════════════════════════════════════════════════════════════════════
    // PARTIE 2 — POSTE B : le médicament arrive-t-il ?
    // On simule un poste B qui n'a jamais vu ce produit : on lui donne une
    // base vierge pour ce produit en utilisant un identifiant que sa base ne
    // contient pas, puis on lance son pull sur le serveur ci-dessus.
    // ════════════════════════════════════════════════════════════════════
    const pidB = StockLedger.id();   // identifiant créé « par le poste A »
    const tB = Date.now();
    serveur.products.push({ id: pidB, code: 'PROPAG2', name: 'Medicament B', status: 'active', salePrice: 500, updatedAt: tB });
    serveur.stock.push({ id: StockLedger.id(), productId: pidB, quantity: 12, updatedAt: tB, lastMovementId: null });

    check(!(await DB.dbGet('products', pidB)), 'Poste B : le médicament est inconnu avant le pull');

    _supabaseInstance = clientPull();
    _lastSessionCheck = Date.now();
    localStorage.setItem('pharma_last_pull_ts', String(tB));
    await DB._internalPullFromSupabase(false);

    const ficheB = await DB.dbGet('products', pidB);
    check(!!ficheB && ficheB.name === 'Medicament B',
      'Poste B : LE MÉDICAMENT CRÉÉ SUR A EST BIEN ARRIVÉ');
    const soldeB = await stockDe(pidB);
    check(!!soldeB && soldeB.quantity === 12,
      'Poste B : LA QUANTITÉ 12 EST BIEN ARRIVÉE');

    // ════════════════════════════════════════════════════════════════════
    // PARTIE 3 — Une quantité MODIFIÉE sur A arrive-t-elle sur B ?
    // ════════════════════════════════════════════════════════════════════
    const tPlusTard = tB + 5000;
    const ligneServeur = serveur.stock.find(s => s.productId === pidB);
    ligneServeur.quantity = 31;
    ligneServeur.updatedAt = tPlusTard;

    localStorage.setItem('pharma_last_pull_ts', String(tPlusTard));
    await DB._internalPullFromSupabase(false);
    check((await stockDe(pidB)).quantity === 31,
      'Poste B : la quantité modifiée sur A (12 → 31) est répercutée');

    // ════════════════════════════════════════════════════════════════════
    // PARTIE 4 — L'HORLOGE : le cas qui faisait tout échouer
    // Le poste A retarde de 2 h. Sa fiche porte donc un updatedAt
    // « dans le passé » par rapport à l'horloge de B. Avant la correction,
    // le seuil de B (une minute) l'excluait définitivement.
    // ════════════════════════════════════════════════════════════════════
    const pidRetard = StockLedger.id();
    const horlogeEnRetard = Date.now() - 2 * 60 * 60 * 1000;
    serveur.products.push({ id: pidRetard, code: 'RETARD', name: 'Cree par poste a l heure fausse',
      status: 'active', salePrice: 700, updatedAt: horlogeEnRetard });
    serveur.stock.push({ id: StockLedger.id(), productId: pidRetard, quantity: 9,
      updatedAt: horlogeEnRetard, lastMovementId: null });

    // Le repère de B est à l'heure : il devance de 2 h la fiche de A.
    localStorage.setItem('pharma_last_pull_ts', String(Date.now()));
    await DB._internalPullFromSupabase(false);

    const ficheRetard = await DB.dbGet('products', pidRetard);
    check(!!ficheRetard,
      'Horloge de A en retard de 2 h : le médicament arrive quand même sur B');
    check((await stockDe(pidRetard))?.quantity === 9,
      'Horloge de A en retard de 2 h : la quantité arrive quand même sur B');

    // ════════════════════════════════════════════════════════════════════
    // PARTIE 5 — Garde-fou : une saisie locale non encore envoyée ne doit
    // JAMAIS être écrasée par le serveur (sinon on perdrait une vente).
    // ════════════════════════════════════════════════════════════════════
    // On utilise le produit de la partie 1 : il a de vrais lots, donc le
    // registre accepte d'écrire dessus (un solde sans lot est refusé, à juste
    // titre, par StockLedger).
    await StockLedger.commit([pid], ctx => ctx.receive(pid, 7, {}, { subType: 'PURCHASE' }));
    const localAvant = await stockDe(pid);
    check(localAvant.quantity === 47 && localAvant._synced === false,
      'Saisie locale de 7 unités en attente d’envoi (40 + 7 = 47)');

    // Le serveur détient encore l'ancien solde et le réaffirme plus récemment.
    const ancienSolde = serveur.stock.find(s => s.productId === pid);
    ancienSolde.quantity = 40;
    ancienSolde.updatedAt = Date.now() + 60000;
    localStorage.setItem('pharma_last_pull_ts', String(Date.now()));
    await DB._internalPullFromSupabase(false);

    check((await stockDe(pid)).quantity === 47,
      'La saisie locale non envoyée n’est PAS écrasée par le serveur (aucune vente perdue)');

  } catch (error) { failures.push(String(error.stack || error)); }
  await fetch('/results', { method: 'POST', body: JSON.stringify({ passed, failures }) });
})();
