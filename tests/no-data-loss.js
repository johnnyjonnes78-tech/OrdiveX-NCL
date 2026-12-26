// Servi uniquement par stock-browser.cjs --nolost sur une origine jetable.
// Deux garanties, pour la configuration réelle du terrain : plusieurs postes
// qui écrivent sans se voir, puis se synchronisent quand la connexion revient.
//   1. Aucun identifiant créé sur un poste ne peut en écraser un autre.
//   2. Le pull incrémental ne laisse pas tomber une écriture venue d'un poste
//      dont l'horloge retarde.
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

  try {
    await DB.initDB();
    DB.AppState.currentUser = { id: 1, role: 'admin', name: 'TEST' };
    await DB.configureSupabase('https://fictive.supabase.co', 'test');

    // ════════════════════════════════════════════════════════════════════
    // 1. Identifiants : plus aucun compteur local
    // ════════════════════════════════════════════════════════════════════
    // Les tables réellement touchées en production par la perte signalée.
    const stores = ['cashRegister', 'patients', 'prescriptions', 'insurancePayments',
                    'purchaseOrders', 'prep_transfers', 'alerts', 'returns', 'auditLog'];
    const createdIds = [];
    for (const store of stores) {
      const id = await DB.dbAdd(store, { note: 'test ' + store, date: '2026-12-25' });
      createdIds.push({ store, id });
      check(Number.isSafeInteger(id) && id > 0, 'Identifiant entier sûr pour ' + store);
      // Un compteur autoIncrement neuf rendrait 1, 2, 3… Le générateur
      // anti-collision est ancré après ID_EPOCH_FLOOR, donc très au-dessus.
      check(id > 1e15, 'Identifiant hors de la zone des compteurs locaux pour ' + store);
      const row = await DB.dbGet(store, id);
      check(row && row.id === id, 'Enregistrement relisible par son identifiant (' + store + ')');
    }
    check(new Set(createdIds.map(e => e.id)).size === createdIds.length,
      'Aucun identifiant répété entre les tables');

    // Deux créations rapprochées dans la même table ne collisionnent pas.
    const rapides = [];
    for (let i = 0; i < 25; i++) rapides.push(DB.dbAdd('cashRegister', { note: 'rafale' + i }));
    const lot = await Promise.all(rapides);
    check(new Set(lot).size === lot.length, '25 écritures simultanées : 25 identifiants distincts');

    // Un identifiant explicite reste respecté (import, restauration, pull).
    const impose = await DB.dbAdd('patients', { id: 4242, name: 'Importé' });
    check(impose === 4242, 'Un identifiant fourni n’est jamais remplacé');

    // Les stores à clé locale ne sont pas touchés.
    await DB.dbAdd('settings', { key: 'test_nolost', value: '1' });
    const reglage = await DB.dbGetByKey('settings', 'test_nolost');
    check(reglage?.value === '1' && reglage.id === undefined,
      'Les réglages gardent leur clé texte, sans identifiant injecté');

    // ════════════════════════════════════════════════════════════════════
    // 2. Marge d'horloge du pull incrémental
    // ════════════════════════════════════════════════════════════════════
    check(_PULL_CLOCK_MARGIN_MS >= 24 * 60 * 60 * 1000,
      'La marge d’horloge couvre au moins une journée de dérive');

    // Un poste dont l'horloge retarde de deux heures : sa fiche doit rester
    // au-dessus du seuil interrogé par un poste à l'heure.
    const maintenant = Date.now();
    let seuilInterroge = null;
    const client = {
      rpc(name) {
        if (name === 'ordivex_terminal_status') {
          return thenable({ data: { uid: 'test', allowed: true, enforced: false }, error: null });
        }
        return thenable({ data: null, error: { message: 'Fonction inconnue', code: 'PGRST202' } });
      },
      from() {
        const query = {
          select() { return this; },
          gte(col, value) { if (seuilInterroge === null) seuilInterroge = value; return this; },
          order() { return this; },
          range() { return thenable({ data: [], error: null }); },
          abortSignal() { return this; },
          then(resolve) { return Promise.resolve({ data: [], error: null }).then(resolve); },
        };
        return query;
      },
      auth: { getSession: async () => ({ data: { session: { user: { id: 'test' } } } }) },
    };

    // Le harnais déclare le réseau hors-ligne par défaut ; le pull sort alors
    // immédiatement sans rien interroger.
    window.NM.isOnline = () => true;
    localStorage.removeItem('pharma_missing_tables');
    localStorage.setItem('pharma_last_pull_ts', String(maintenant));
    _supabaseInstance = client;
    _lastSessionCheck = Date.now();
    DB.AppState._confirmedOffline = false;
    try { await DB._internalPullFromSupabase(false); } catch (e) { /* lecture vide */ }

    check(seuilInterroge !== null, 'Le pull incrémental a bien interrogé un seuil');
    const ecartCouvert = maintenant - seuilInterroge;
    check(ecartCouvert >= 2 * 60 * 60 * 1000,
      'Une horloge en retard de 2 h reste couverte par le seuil interrogé');
    check(ecartCouvert >= 24 * 60 * 60 * 1000 - 1000,
      'Le seuil remonte bien d’une journée (' + Math.round(ecartCouvert / 3600000) + ' h)');

    // ════════════════════════════════════════════════════════════════════
    // 3. Mouvements de caisse : plus aucun champ amputé à l'envoi
    //    'updatedAt' était retiré de chaque envoi alors que la colonne
    //    existe : le pull incrémental filtrant sur .gte('updatedAt', …), les
    //    mouvements de caisse n'étaient jamais renvoyés automatiquement aux
    //    autres postes.
    // ════════════════════════════════════════════════════════════════════
    // Simuler un poste déjà en service qui avait appris ces exclusions.
    localStorage.setItem('pharma_bad_columns', JSON.stringify({
      cashRegister: ['category', 'subCategory', 'description', 'employeeId', 'createdAt', 'updatedAt'],
    }));
    localStorage.removeItem('pharma_caisse_schema_9_13_17');

    await DB.dbAdd('cashRegister', {
      type: 'sortie', category: 'RH', subCategory: 'avance', description: 'Avance employe',
      employeeId: 55, amount: 1000, date: '2026-12-25', createdAt: new Date().toISOString(),
    });

    const envoyes = [];
    const caisse = {
      rpc(name) {
        if (name === 'ordivex_terminal_status') {
          return thenable({ data: { uid: 'test', allowed: true, enforced: false }, error: null });
        }
        return thenable({ data: null, error: { message: 'Fonction inconnue', code: 'PGRST202' } });
      },
      from(table) {
        return {
          upsert(rows) { if (table === 'cashRegister') envoyes.push(...rows); return thenable({ data: null, error: null }); },
          select() { return { in: () => thenable({ data: [], error: null }), eq: () => thenable({ data: [], error: null }) }; },
          delete() { return { eq: () => thenable({ data: null, error: null }) }; },
        };
      },
      auth: { getSession: async () => ({ data: { session: { user: { id: 'test' } } } }) },
    };
    _supabaseInstance = caisse;
    _lastSessionCheck = Date.now();
    try { await DB._internalSyncToSupabase(true); } catch (e) { /* stock absent */ }

    check(envoyes.length > 0, 'Le mouvement de caisse a bien été envoyé');
    const mouvement = envoyes.find(r => r.category === 'RH') || envoyes[0];
    check(mouvement.updatedAt != null,
      'updatedAt est conservé — sans lui, aucun autre poste ne reçoit le mouvement');
    check(mouvement.category === 'RH', 'La catégorie du mouvement est conservée');
    check(mouvement.subCategory === 'avance', 'La sous-catégorie est conservée');
    check(mouvement.description === 'Avance employe', 'Le libellé est conservé');
    check(mouvement.employeeId === 55, 'L’employé concerné est conservé');
    check(mouvement.createdAt != null, 'La date de création est conservée');

    const cachePurge = JSON.parse(localStorage.getItem('pharma_bad_columns') || '{}');
    check(!(cachePurge.cashRegister || []).includes('updatedAt'),
      'Le poste déjà en service a bien purgé ce qu’il avait appris');

    // ════════════════════════════════════════════════════════════════════
    // 4. Une écriture LOCALE qui échoue doit remonter en erreur
    //    Avant, dbAdd/dbPut résolvaient avec null : l'appelant continuait
    //    comme si l'enregistrement avait réussi, et la donnée disparaissait
    //    avant même d'entrer dans la file de synchronisation.
    // ════════════════════════════════════════════════════════════════════
    await DB.dbAdd('insurances', { code: 'DOUBLON', name: 'Premiere' });

    let rejet = null;
    try { await DB.dbAdd('insurances', { code: 'DOUBLON', name: 'Seconde' }); }
    catch (e) { rejet = e; }
    check(rejet !== null,
      'Une écriture locale refusée remonte en erreur au lieu de résoudre null');
    check(/constraint/i.test(rejet.name + ' ' + rejet.message),
      'L’erreur porte son type — les gardes existantes peuvent la reconnaître');
    check(rejet.store === 'insurances', 'L’erreur indique la table concernée');

    // Même garantie sur dbPut.
    let rejetPut = null;
    try { await DB.dbPut('insurances', { id: 987654321, code: 'DOUBLON', name: 'Troisieme' }); }
    catch (e) { rejetPut = e; }
    check(rejetPut !== null, 'dbPut remonte aussi les écritures refusées');

    // Et une écriture valide continue de fonctionner normalement.
    const idValide = await DB.dbAdd('insurances', { code: 'UNIQUE_OK', name: 'Valide' });
    check(Number.isSafeInteger(idValide) && idValide > 0,
      'Une écriture valide renvoie toujours son identifiant');

    // ════════════════════════════════════════════════════════════════════
    // 5. Le cache des colonnes refusées suit la version de l'application
    //    Il était définitif par appareil : un poste ayant appris à refuser une
    //    colonne l'amputait pour toujours, même après correction du schéma,
    //    pendant qu'un poste plus récent l'envoyait. Même pharmacie, deux
    //    comportements.
    // ════════════════════════════════════════════════════════════════════
    const syncCaisse = async () => {
      _supabaseInstance = caisse;
      _lastSessionCheck = Date.now();
      try { await DB._internalSyncToSupabase(true); } catch (e) { /* stock absent */ }
    };

    window.APP_VERSION = '9.13.17';
    localStorage.setItem('pharma_bad_columns', JSON.stringify({ patients: ['champApprisAvant'] }));
    localStorage.setItem('pharma_bad_columns_version', '9.13.16');   // poste resté sur l'ancienne version
    await syncCaisse();

    const apresMaj = JSON.parse(localStorage.getItem('pharma_bad_columns') || '{}');
    check(!(apresMaj.patients || []).includes('champApprisAvant'),
      'Changement de version : ce que le poste avait appris est réinitialisé');
    check(localStorage.getItem('pharma_bad_columns_version') === '9.13.17',
      'La version du cache est enregistrée');

    // Même version : surtout ne pas réapprendre à chaque cycle (ce serait la
    // rafale de requêtes que ce cache sert justement à éteindre).
    localStorage.setItem('pharma_bad_columns', JSON.stringify({ patients: ['colonneReellementAbsente'] }));
    await syncCaisse();
    const memeVersion = JSON.parse(localStorage.getItem('pharma_bad_columns') || '{}');
    check((memeVersion.patients || []).includes('colonneReellementAbsente'),
      'Même version : le cache appris est conservé, aucun réapprentissage inutile');

    // Sans version disponible, on ne touche à rien (aucune purge hasardeuse).
    delete window.APP_VERSION;
    localStorage.setItem('pharma_bad_columns', JSON.stringify({ patients: ['conserve'] }));
    await syncCaisse();
    const sansVersion = JSON.parse(localStorage.getItem('pharma_bad_columns') || '{}');
    check((sansVersion.patients || []).includes('conserve'),
      'Sans version disponible : le cache est laissé intact');

  } catch (error) { failures.push(String(error.stack || error)); }
  await fetch('/results', { method: 'POST', body: JSON.stringify({ passed, failures }) });
})();
