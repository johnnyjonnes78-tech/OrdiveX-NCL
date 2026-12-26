// Servi uniquement par stock-browser.cjs --cadence sur une origine jetable.
// Vérifie le filet de secours adaptatif : tant qu'il reste des écritures à
// propager, le poste repasse vite ; une fois tout confirmé, il relâche.
(async () => {
  if (location.hostname !== '127.0.0.1' || !window.failures) return;
  const passed = [];
  const check = (ok, label) => {
    if (!ok) throw new Error(label);
    passed.push(label);
  };

  // Neutraliser le démarrage réseau réel (aucun accès sortant dans ce harnais).
  NM._startup = () => {};
  clearTimeout(NM._fallbackTimer);

  // Déclenche un seul tour du filet de secours et renvoie la cadence qu'il a
  // choisie pour le tour suivant, sans laisser la boucle se poursuivre.
  function oneRound() {
    return new Promise(resolve => {
      const real = NM._scheduleFallbackSync.bind(NM);
      let first = true;
      NM._scheduleFallbackSync = function (delay) {
        if (first) { first = false; return real(delay); }
        NM._scheduleFallbackSync = real;   // rendre la main
        resolve(delay);
      };
      NM._scheduleFallbackSync(0);
    });
  }

  try {
    await DB.initDB();
    await DB.configureSupabase('https://fictive.supabase.co', 'test');

    let pulls = 0, syncs = 0;
    NM.requestPull = () => { pulls++; };
    NM.requestSync = () => { syncs++; };

    check(NM.FALLBACK_BUSY_MS < NM.FALLBACK_IDLE_MS,
      'La cadence chargée est plus rapide que la cadence au repos');

    // ── 1. File vide : cadence relâchée, pull seul ────────────────────────
    NM.state = NetworkState.ONLINE;
    window.OperationQueue.countPending = async () => 0;
    pulls = syncs = 0;
    let next = await oneRound();
    check(next === NM.FALLBACK_IDLE_MS, 'File vide : la cadence se relâche (5 min)');
    check(pulls === 1 && syncs === 0, 'File vide : on relit sans réémettre');

    // ── 2. Écritures en attente : cadence rapide, pull ET envoi ───────────
    window.OperationQueue.countPending = async () => 3;
    pulls = syncs = 0;
    next = await oneRound();
    check(next === NM.FALLBACK_BUSY_MS, 'Travail en attente : cadence rapide (45 s)');
    check(pulls === 1 && syncs === 1, 'Travail en attente : on relit ET on réémet');

    // ── 3. Hors ligne : rien n'est tenté, la boucle survit ────────────────
    NM.state = NetworkState.OFFLINE;
    pulls = syncs = 0;
    next = await oneRound();
    check(pulls === 0 && syncs === 0, 'Hors ligne : aucune tentative (le backoff garde la main)');
    check(next === NM.FALLBACK_IDLE_MS, 'Hors ligne : le filet de secours reste armé');

    // ── 4. Une erreur de comptage n'arrête jamais le filet ────────────────
    NM.state = NetworkState.ONLINE;
    window.OperationQueue.countPending = async () => { throw new Error('base occupée'); };
    pulls = syncs = 0;
    next = await oneRound();
    check(Number.isFinite(next) && next > 0, 'Erreur de comptage : le filet se reprogramme quand même');

    // ── 5. Absence totale d'OperationQueue : aucun plantage ───────────────
    const saved = window.OperationQueue;
    window.OperationQueue = undefined;
    next = await oneRound();
    check(next === NM.FALLBACK_IDLE_MS, 'Sans file d’opérations : repli sur la cadence au repos');
    window.OperationQueue = saved;

  } catch (error) { failures.push(String(error.stack || error)); }
  clearTimeout(NM._fallbackTimer);
  await fetch('/results', { method: 'POST', body: JSON.stringify({ passed, failures }) });
})();
