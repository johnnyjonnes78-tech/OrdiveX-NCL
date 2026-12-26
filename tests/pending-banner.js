// Servi uniquement par stock-browser.cjs --banner sur une origine jetable.
//
// Indicateur permanent des écritures de stock bloquées. Le piège de ce genre
// d'alerte est le faux positif : une pharmacie qui travaille hors ligne toute
// la journée, ou fermée le week-end, a NORMALEMENT des écritures en attente.
// Le bandeau ne doit apparaître que lorsque le poste est en ligne et que la
// file ne se vide pourtant pas.
(async () => {
  if (location.hostname !== '127.0.0.1' || !window.failures) return;
  const passed = [];
  const check = (ok, label) => {
    if (!ok) throw new Error(label);
    passed.push(label);
  };

  // Le harnais ne sert pas index.html : on recrée l'élément tel qu'il y est
  // déclaré (<div id="pending-stock-banner" style="display:none">).
  const banner = document.createElement('div');
  banner.id = 'pending-stock-banner';
  banner.style.display = 'none';
  document.body.insertBefore(banner, document.getElementById('app-content'));
  const visible = () => banner.style.display !== 'none';

  // Vieillir une opération de la file sans toucher à son contenu métier.
  async function vieillir(heures) {
    const tx = db.transaction('syncQueue', 'readwrite');
    const store = tx.objectStore('syncQueue');
    await new Promise((resolve, reject) => {
      const lecture = store.index('status').getAll('stock_pending');
      lecture.onsuccess = () => {
        for (const entry of lecture.result) {
          store.put({ ...entry, createdAt: Date.now() - heures * 3600000 });
        }
      };
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
  }

  try {
    await DB.initDB();
    DB.AppState.currentUser = { id: 1, role: 'admin', name: 'TEST' };
    await DB.configureSupabase('https://fictive.supabase.co', 'test');

    // ── 1. File vide : aucun bandeau ──────────────────────────────────────
    window.NM.isOnline = () => true;
    let info = await DB.refreshPendingBanner();
    check(info === null && !visible(), 'File vide : aucun bandeau');

    // ── 2. Écriture récente : aucun bandeau (la synchro a le temps) ───────
    const pid = await DB.dbAdd('products', { code: 'BAN1', name: 'Medicament', status: 'active', salePrice: 100 });
    await StockLedger.commit([pid], ctx =>
      ctx.receive(pid, 5, { expiryDate: '2031-01-01' }, { subType: 'PURCHASE' }));
    info = await DB.refreshPendingBanner();
    check(info && info.count >= 1, 'La file est bien vue comme non vide');
    check(!visible(), 'Écriture récente : aucun bandeau');

    // ── 3. Hors ligne depuis longtemps : TOUJOURS aucun bandeau ──────────
    // C'est le cas des pharmacies qui travaillent hors ligne la journée et se
    // connectent le soir. Alerter ici serait un faux positif permanent.
    await vieillir(72);
    window.NM.isOnline = () => false;
    info = await DB.refreshPendingBanner();
    check(info && info.ageHours >= 72, 'L’ancienneté de 72 h est bien mesurée');
    check(!visible(), 'Hors ligne depuis 3 jours : aucun bandeau (situation normale)');

    // ── 4. En ligne et toujours bloqué : le bandeau apparaît ─────────────
    window.NM.isOnline = () => true;
    info = await DB.refreshPendingBanner();
    check(visible(), 'En ligne et bloqué depuis 3 jours : le bandeau apparaît');
    check(banner.textContent.includes('3 jours'), 'Le bandeau annonce l’ancienneté (3 jours)');
    check(/produit/.test(banner.textContent), 'Le bandeau indique les produits concernés');
    check(banner.textContent.includes('ne les ressaisissez pas'),
      'Le bandeau dit explicitement de ne pas ressaisir les quantités');
    check(!!banner.querySelector('a'), 'Le bandeau propose l’accès au contrôle du stock');

    // ── 5. Juste sous le seuil : rien ────────────────────────────────────
    await vieillir(23);
    info = await DB.refreshPendingBanner();
    check(info.ageHours === 23 && !visible(), '23 h d’attente : encore sous le seuil, aucun bandeau');

    // ── 6. Refus explicite du serveur : message adapté ───────────────────
    await vieillir(30);
    const marque = db.transaction('syncQueue', 'readwrite');
    const fileStore = marque.objectStore('syncQueue');
    await new Promise((resolve, reject) => {
      const lecture = fileStore.index('status').getAll('stock_pending');
      lecture.onsuccess = () => {
        for (const entry of lecture.result) {
          fileStore.put({ ...entry, productRefusal: { at: Date.now() } });
        }
      };
      marque.oncomplete = resolve;
      marque.onabort = () => reject(marque.error);
    });
    info = await DB.refreshPendingBanner();
    check(info.refused === true, 'Le refus serveur est bien détecté');
    check(visible() && banner.textContent.includes('refusé'),
      'Refus serveur : le bandeau le dit explicitement');

    // ── 7. La file se vide : le bandeau disparaît ────────────────────────
    await new Promise((resolve, reject) => {
      const tx = db.transaction('syncQueue', 'readwrite');
      const store = tx.objectStore('syncQueue');
      const lecture = store.index('status').getAll('stock_pending');
      lecture.onsuccess = () => { for (const e of lecture.result) store.delete(e.id); };
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
    info = await DB.refreshPendingBanner();
    check(info === null && !visible(), 'File vidée : le bandeau disparaît');

    // ── 8. Absence de l'élément : aucune erreur ──────────────────────────
    banner.remove();
    const sansElement = await DB.refreshPendingBanner();
    check(sansElement === null, 'Sans l’élément dans la page : aucun plantage');

  } catch (error) { failures.push(String(error.stack || error)); }
  await fetch('/results', { method: 'POST', body: JSON.stringify({ passed, failures }) });
})();
