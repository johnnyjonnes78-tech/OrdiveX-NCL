// Ce script est servi uniquement par stock-browser.cjs --refresh sur une
// origine jetable. Il vérifie que la synchronisation n'écrase plus le DOM du
// Catalogue Produits ni du Tableau de bord, et que les compteurs restent
// pourtant exacts.
(async () => {
  if (location.hostname !== '127.0.0.1' || !window.failures) return;
  const passed = [];
  const check = (ok, label) => {
    if (!ok) throw new Error(label);
    passed.push(label);
  };

  // ── Compléments de stubs propres à ce mode ──────────────────────────────
  const renderCalls = [];
  window.Router = {
    register() {}, navigate() {}, onLeave() {},
    // Un rendu complet (celui qui écrase innerHTML) passe forcément par ici :
    // c'est la preuve la plus directe qu'un rafraîchissement doux a eu lieu
    // ou non, indépendamment de ce qu'on observe dans le DOM.
    render(page) { renderCalls.push(page); },
    routes: { products: true, dashboard: true },
    currentPage: 'products',
  };
  window.Charts = { line() {}, donut() {} };
  Object.assign(window.UI, {
    formatCurrency: n => String(Math.round(Number(n) || 0)),
    // Granularité au jour, comme le vrai UI.formatDate (js/ui.js) : le
    // tableau de bord affiche la date du jour dans son en-tête, et un stub
    // plus précis ferait différer le HTML à chaque milliseconde.
    formatDate: d => d ? new Date(d).toISOString().slice(0, 10) : '—',
    formatPercent: n => String(Math.round(Number(n) || 0)) + '%',
    expiryBadge: () => '',
    loading(container, message) { container.innerHTML = '<p>' + message + '</p>'; },
    // Assez fidèle pour compter les lignes rendues ; le rendu réel des
    // colonnes est couvert ailleurs et n'est pas l'objet de ces tests.
    table(host, columns, rows) {
      host.innerHTML = '<table><tbody>' +
        rows.map(r => '<tr data-row-id="' + r.id + '"></tr>').join('') + '</tbody></table>';
    },
  });

  const container = document.getElementById('app-content');
  const make = (code, price) => DB.dbAdd('products', {
    code, name: code, status: 'active', salePrice: price, purchasePrice: 1,
  });
  const receipt = (pid, n) => StockLedger.commit([pid], ctx =>
    ctx.receive(pid, n, { expiryDate: '2031-01-01' }, { subType: 'PURCHASE' }));

  try {
    await DB.initDB();
    DB.AppState.currentUser = { id: 1, role: 'admin', name: 'TEST' };
    await DB.configureSupabase('https://fictive.supabase.co', 'test');

    // ════════════════════════════════════════════════════════════════════
    // CATALOGUE PRODUITS
    // ════════════════════════════════════════════════════════════════════
    const pid = await make('REFRESH1', 1000);
    await receipt(pid, 10);
    await renderProducts(container);
    check(!!document.getElementById('prod-table-container'), 'Catalogue rendu');
    check(document.getElementById('prod-kpi-vente')?.textContent === '10000',
      'KPI valeur de vente au premier rendu (10 × 1000)');

    // Identité des nœuds : si innerHTML était réécrit, ces références
    // deviendraient orphelines et getElementById renverrait d'autres objets.
    const searchNode = document.getElementById('prod-search');
    const kpiNode = document.getElementById('prod-kpi-vente');
    const headerNode = container.querySelector('.page-header');

    // 1. Un pull qui ne change rien ne doit pas reconstruire la page.
    renderCalls.length = 0;
    _silentRefreshPage('products', ['products']);
    await new Promise(r => setTimeout(r, 60));
    check(renderCalls.length === 0, 'Pull sans changement : aucun rendu complet du catalogue');
    check(document.getElementById('prod-search') === searchNode &&
          document.getElementById('prod-kpi-vente') === kpiNode &&
          container.querySelector('.page-header') === headerNode,
      'Pull sans changement : le DOM du catalogue n’est pas réécrit');

    // 2. La frappe en cours et le focus survivent au rafraîchissement.
    searchNode.value = 'REFRESH';
    searchNode.focus();
    check(document.activeElement === searchNode, 'Focus posé sur la recherche');
    await window._softRefreshProducts();
    check(document.getElementById('prod-search') === searchNode &&
          searchNode.value === 'REFRESH' && document.activeElement === searchNode,
      'La saisie en cours et le focus survivent au rafraîchissement');
    searchNode.value = '';

    // 3. Les compteurs suivent réellement les données.
    await receipt(pid, 5);
    await window._softRefreshProducts();
    check(document.getElementById('prod-kpi-vente') === kpiNode && kpiNode.textContent === '15000',
      'KPI mis à jour sans réécrire le nœud (15 × 1000)');

    // 4. Une fiche supprimée ailleurs ne reste pas cochée.
    window._selectedProductIds = new Set([pid, 999999]);
    await window._softRefreshProducts();
    check(window._selectedProductIds.has(pid) && !window._selectedProductIds.has(999999),
      'Sélection conservée, fiche disparue retirée');
    window._selectedProductIds = new Set();

    // 5. Pagination : conservée par la synchro, remise à 1 par l'utilisateur.
    for (let i = 0; i < 105; i++) await make('BULK' + i, 10);
    await window._softRefreshProducts();
    window._prodPage = 2;
    await window._softRefreshProducts();
    check(window._prodPage === 2, 'La synchro ne téléporte pas hors de la page lue');
    filterProducts();
    check(window._prodPage === 1, 'Une action de l’utilisateur revient bien page 1');

    // 6. Page masquée : aucun travail, aucune erreur.
    const savedHtml = container.innerHTML;
    container.innerHTML = '';
    await window._softRefreshProducts();
    check(container.innerHTML === '', 'Catalogue absent du DOM : rafraîchissement sans effet');
    container.innerHTML = savedHtml;

    // ════════════════════════════════════════════════════════════════════
    // TABLEAU DE BORD
    // ════════════════════════════════════════════════════════════════════
    window.Router.currentPage = 'dashboard';
    _dashCache.html = null;
    _dashCache.ts = 0;
    await renderDashboard(container);
    check(container.childElementCount > 0 && !!_dashCache.html, 'Tableau de bord rendu');

    // 7. Deux pulls sans changement : aucune réécriture, aucun rendu complet.
    const dashNode = container.firstElementChild;
    renderCalls.length = 0;
    _silentRefreshPage('dashboard', ['stock']);
    await new Promise(r => setTimeout(r, 60));
    await window._softRefreshDashboard();
    check(renderCalls.length === 0, 'Pull sans changement : aucun rendu complet du tableau de bord');
    check(container.firstElementChild === dashNode,
      'Pull sans changement : le DOM du tableau de bord n’est pas réécrit');

    // 8. Un simple mouvement de quantité ne doit RIEN repeindre : aucun
    //    indicateur du tableau de bord n'affiche de quantité (ventes du jour,
    //    CA du mois, nombre de produits actifs, alertes). C'est précisément
    //    le cas courant d'un pull, et la source du clignotement signalé.
    const beforeQty = _dashCache.html;
    await receipt(pid, 7);
    await window._softRefreshDashboard();
    check(_dashCache.html === beforeQty && container.firstElementChild === dashNode,
      'Mouvement de quantité seul : aucun repeint du tableau de bord');

    // 8b. En revanche, une donnée réellement affichée doit être répercutée.
    await make('REFRESH2', 500);
    await window._softRefreshDashboard();
    check(_dashCache.html !== beforeQty, 'Nouveau produit répercuté sur le tableau de bord');
    const activeCount = (await DB.dbGetAll('products')).filter(p => p.status !== 'inactive').length;
    check(container.textContent.includes(activeCount.toLocaleString('fr-FR')),
      'Compteur « Produits Actifs » à jour (' + activeCount + ')');

    // 9. Garde-fou : si le DOM a été vidé, le rendu identique doit repeindre
    //    malgré tout — jamais de page blanche.
    const stable = _dashCache.html;
    await window._softRefreshDashboard();
    check(_dashCache.html === stable, 'Rendu stabilisé');
    container.innerHTML = '';
    await window._softRefreshDashboard();
    check(container.childElementCount > 0, 'DOM vidé : le tableau de bord se repeint au lieu de rester blanc');

    // 10. Hors de la page, aucun rendu.
    window.Router.currentPage = 'sales';
    container.innerHTML = '';
    await window._softRefreshDashboard();
    check(container.childElementCount === 0, 'Hors du tableau de bord : aucun rendu');

  } catch (error) { failures.push(String(error.stack || error)); }
  await fetch('/results', { method: 'POST', body: JSON.stringify({ passed, failures }) });
})();
