/**
 * OrdiveX — Gestion des Stocks
 */

function buildStockRows(products, stockAll, lots, settings) {
  const describe = StockLedger.stockIndex(stockAll, lots);
  const threshold = Number(settings.find(s => s.key === 'min_stock_alert')?.value) || 10;
  return products.filter(p => p.status !== 'inactive').map(p => ({
    ...p, ...describe(p), minStock: Number(p.minStock ?? threshold)
  }));
}

// Définition unique de « expiration proche » / « déjà expiré », partagée par
// le compteur et le filtre. Les deux divergeaient : le compteur additionnait
// des LOTS (y compris vides ou déjà périmés) alors que la liste affiche des
// PRODUITS ayant encore du stock et pas encore périmés — d'où un chiffre
// annoncé bien supérieur au nombre de lignes réellement listées.
function matchesExpiry(product, status) {
  const matchesDate = value => {
    const date = StockLedger.expiryDay(value);
    if (!date) return false;
    const days = UI.daysUntilExpiry(date);
    return status === 'expired' ? days <= 0 : days > 0 && days <= 90;
  };
  return product.lots.some(l => l.quantity > 0 && matchesDate(l.expiryDate)) ||
    (!product.nextLotExpiry && product.currentStock > 0 && matchesDate(product.expiryDate));
}

function stockDiagnostics(products, stocks, lots) {
  const rows = StockLedger.unlinked(products, stocks, lots);
  window._unlinkedStockRows = rows;
  const mount = document.getElementById('stock-unlinked');
  if (!mount) return;
  const wasOpen = mount.querySelector('details')?.open;
  mount.dataset.count = rows.length;
  if (!rows.length) { mount.replaceChildren(); return; }
  const count = rows.reduce((n, r) => n + r.units, 0);
  // Masquable une fois lu (cas courant : des médicaments viennent d'être
  // supprimés, les soldes orphelins sont donc attendus). La signature inclut
  // le nombre de références ET d'unités : toute évolution réaffiche le bloc.
  // dataset.count reste renseigné ci-dessus pour les autres écrans.
  const noticeKey = 'orphans-stock', noticeSig = rows.length + '-' + count;
  if (UI.noticeDismissed(noticeKey, noticeSig)) { mount.replaceChildren(); return; }
  const numericId = row => Number.isSafeInteger(row.productId) ? row.productId : 'Inconnu';
  // Réservé aux cas les plus simples (un seul solde, pas de doublon) — les
  // références avec plusieurs soldes ou une anomalie numérique nécessitent une
  // vérification manuelle avant toute action, jamais une création en un clic.
  const canClaim = row => !row.invalid && row.balances === 1 && Number.isSafeInteger(row.productId) &&
    DB.AppState.currentUser?.role === 'admin' && Auth.can('stock_adjust');
  const anomalyText = row => row.invalid || row.balances > 1 ? 'À contrôler' : '';
  // values() sert exclusivement à l'export CSV : jamais de HTML dans cette fonction.
  const values = row => [numericId(row), row.balances, row.balances ? row.units : 'Absent',
    row.lots, row.lotUnits, anomalyText(row)];
  const titles = ['Identifiant produit', 'Soldes', 'Unités enregistrées', 'Lots', 'Unités des lots physiques', 'Anomalie'];
  const rowHTML = row => '<tr>' + [numericId(row), row.balances, row.balances ? row.units : 'Absent', row.lots, row.lotUnits]
    .map(v => '<td>' + v + '</td>').join('') +
    '<td>' + (anomalyText(row) || (canClaim(row) ? `<button type="button" class="btn btn-xs btn-danger" onclick="showClaimOrphanStock(${row.productId})">Créer la fiche</button>` : '')) + '</td></tr>';
  mount.innerHTML = `
    <details class="card" style="padding:12px;margin-bottom:12px" ${wasOpen ? 'open' : ''}>
      <summary style="cursor:pointer;color:var(--danger)">${UI.noticeCloseButton(noticeKey, noticeSig, 'stock-unlinked')}<strong>${rows.length} référence(s) sans fiche produit · ${count} unités dans les soldes</strong></summary>
      <p>Ces lignes restent conservées à part. Vérifiez la synchronisation, les justificatifs de réception et le comptage avant toute régularisation. Les deux colonnes de quantités ne s’additionnent pas.</p>
      ${rows.length > 25 ? '<p>Les 25 premières références sont affichées par quantité décroissante.</p>' : ''}
      ${Auth.can('stock_export') ? '<button type="button" id="stock-unlinked-export" class="btn btn-secondary">Exporter toutes les références sans fiche (CSV)</button>' : ''}
      <div style="overflow:auto"><table><thead><tr>${[...titles.slice(0,-1), 'Anomalie / Action'].map(t => '<th>' + t + '</th>').join('')}</tr></thead>
      <tbody>${rows.slice(0,25).map(rowHTML).join('')}</tbody></table></div>
    </details>`;
  if (window.lucide) lucide.createIcons();
  // Cible explicite : ce bloc contient aussi le bouton de fermeture et les
  // boutons « Créer la fiche », qu'un querySelector('button') attraperait.
  mount.querySelector('#stock-unlinked-export')?.addEventListener('click', () => {
    if (!Auth.can('stock_export')) return;
    const csv = [titles, ...rows.map(values)].map(cells => cells.join(';')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['\uFEFF', csv], {type:'text/csv;charset=utf-8'}));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'references-sans-fiche.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}

function reserveLotsForTransfer(products, lots) {
  const active = new Set(products.filter(p => p.status !== 'inactive').map(p => p.id));
  return lots.filter(l => active.has(l.productId) && l.status === 'active' && l.location === 'reserve' && l.quantity > 0);
}

async function renderStock(container) {
  UI.loading(container, 'Chargement des stocks...');

  const {products:allProducts, stock:stockAll, lots, settings} =
    await DB.readSnapshot(['products','stock','lots','settings']);
  const products = allProducts.filter(p => p.status !== 'inactive');
  await new Promise(r => setTimeout(r, 0));
  const stockData = buildStockRows(products, stockAll, lots, settings || []);
  const mismatchCount = stockData.filter(p => p.stockMismatch || p.noLot).length;
  // Compte les LOTS (pas les produits) en réserve avec du stock réel — sert
  // au bouton de transfert groupé vers le rayon (ex: après un import stock
  // CSV sans colonne Emplacement, qui met tout en réserve par défaut).
  const reserveLotsCount = reserveLotsForTransfer(allProducts, lots).length;

  // Stats
  const totalProducts = products.length;
  const inStock = stockData.filter(p => p.currentStock > 0).length;
  const ruptures = stockData.filter(p => p.confirmedZero).length;
  const uninitialized = stockData.filter(p => p.uninitialized).length;
  const lowStock = stockData.filter(p => p.currentStock > 0 && p.currentStock <= p.minStock).length;

  const alertExpiry = stockData.filter(p => matchesExpiry(p, 'expiry')).length;
  const expiredCount = stockData.filter(p => matchesExpiry(p, 'expired')).length;

  container.innerHTML = `
    <div class="page-header">
      <div>
        <h1 class="page-title">Gestion des Stocks</h1>
        <p class="page-subtitle">Inventaire temps réel — ${totalProducts} produits référencés</p>
      </div>
      <div class="header-actions">
        ${Auth.can('stock_print') || Auth.can('stock_export') ? `<button class="btn btn-secondary" onclick="exportStockPDF()"><i data-lucide="printer"></i> PDF</button>` : ''}
        ${Auth.can('stock_import') ? `<button class="btn btn-secondary" onclick="showImportStockModal()"><i data-lucide="upload"></i> Importer Stock (CSV)</button>` : ''}
        <input type="file" id="import-stock-file" accept=".csv" style="display:none" onchange="importStockCsv(event)">
        ${Auth.can('po_receive') || Auth.can('stock_adjust') ? `<button class="btn btn-primary" onclick="renderStockEntry()"><i data-lucide="plus"></i> Entrée Stock</button>` : ''}
        <button class="btn btn-secondary" onclick="bulkRepairStockLots()">Vérifier les écarts</button>
        ${Auth.can('stock_adjust') ? '<button type="button" class="btn btn-secondary" onclick="StockRepair.open(this)"><i data-lucide="list-checks"></i> Corriger les écarts</button>' : ''}
        ${DB.AppState.currentUser?.role === 'admin' && Auth.can('stock_adjust') ? '<button type="button" class="btn btn-danger" onclick="StockBulkFix.open(this)"><i data-lucide="wand-2"></i> Tout corriger en une fois</button>' : ''}
        ${reserveLotsCount > 0 && (Auth.can('stock_adjust') || DB.AppState.currentUser?.role === 'admin') ? `<button class="btn btn-secondary" onclick="bulkTransferAllToRayon()"><i data-lucide="arrow-right-left"></i> Transférer tout vers le rayon (${reserveLotsCount})</button>` : ''}
      </div>
    </div>
    <div id="stock-unlinked"></div>
    <div class="stats-bar">
      <div class="stat-chip stat-blue" style="cursor:pointer" title="Tous les produits — clic pour retirer les filtres" onclick="resetStockFilters()"><span class="stat-val" id="stat-total">${totalProducts}</span><span class="stat-label">Produits</span></div>
      <div class="stat-chip stat-green" style="cursor:pointer" title="Produits avec du stock — clic pour filtrer" onclick="document.getElementById('stock-filter-status').value='instock';filterStock()"><span class="stat-val" id="stat-instock">${inStock}</span><span class="stat-label">En Stock</span></div>
      <div class="stat-chip stat-orange" style="cursor:pointer" title="Stock bas — clic pour filtrer" onclick="document.getElementById('stock-filter-status').value='low';filterStock()"><span class="stat-val" id="stat-low">${lowStock}</span><span class="stat-label">Stock Bas</span></div>
      <div class="stat-chip stat-red" style="cursor:pointer" title="Stock enregistré à zéro" onclick="document.getElementById('stock-filter-status').value='confirmed';filterStock()"><span class="stat-val" id="stat-ruptures">${ruptures}</span><span class="stat-label">Ruptures confirmées</span></div>
      <div class="stat-chip stat-purple" style="cursor:pointer" title="Produits encore en stock dont un lot expire dans moins de 90 jours — clic pour filtrer" onclick="document.getElementById('stock-filter-status').value='expiry';filterStock()"><span class="stat-val" id="stat-expiry">${alertExpiry}</span><span class="stat-label">Exp. < 90j</span></div>
      <div class="stat-chip stat-red" id="stock-expired" style="cursor:pointer;${expiredCount ? '' : 'display:none'}" title="Produits encore en stock dont un lot est déjà périmé — clic pour filtrer" onclick="document.getElementById('stock-filter-status').value='expired';filterStock()"><span class="stat-val" id="stat-expired">${expiredCount}</span><span class="stat-label">Déjà expiré</span></div>
      <div class="stat-chip stat-red" id="stock-mismatch" style="cursor:pointer;${mismatchCount ? '' : 'display:none'}" onclick="document.getElementById('stock-filter-status').value='mismatch';filterStock()"><span class="stat-val" id="stat-mismatch">${mismatchCount}</span><span class="stat-label">⚠ Incohérences</span></div>
      <div class="stat-chip" id="stock-uninitialized" style="cursor:pointer" onclick="document.getElementById('stock-filter-status').value='uninitialized';filterStock()"><span class="stat-val" id="stat-uninitialized">${uninitialized}</span><span class="stat-label">Sans stock initial</span></div>
    </div>

    <!-- Filters -->
    <div class="filter-bar">
      <input type="text" id="stock-search" placeholder="Chercher un produit..." class="filter-input" oninput="filterStock()">
      <select id="stock-filter-status" class="filter-select" onchange="filterStock()">
        <option value="">Tous les états</option>
        <option value="instock">En stock (tout niveau)</option>
        <option value="ok">En stock normal</option>
        <option value="low">Stock bas</option>
        <option value="rupture">Rupture (y compris sans stock initial)</option>
        <option value="confirmed">Rupture confirmée (stock à zéro)</option>
        <option value="expiry">Expiration proche</option>
        <option value="expired">Déjà expiré</option>
        <option value="mismatch">⚠ Écarts à vérifier</option>
        <option value="uninitialized">Sans stock initial</option>
      </select>
      <select id="stock-filter-location" class="filter-select" onchange="filterStock()">
        <option value="">Tous les emplacements</option>
        <option value="rayon">En Rayon</option>
        <option value="reserve">En Réserve</option>
      </select>
      <select id="stock-filter-category" class="filter-select" onchange="filterStock()">
        <option value="">Toutes catégories</option>
        ${(() => {
          const allProductCats = new Set(products.map(p => (p.category || '').trim()).filter(Boolean));
          const builtOptions = (window._PHARMA_CATEGORIES || []).map(g => {
            const existingItems = g.items.filter(item => allProductCats.has(item));
            if (existingItems.length === 0) return '';
            return `<optgroup label="${g.group}">${existingItems.map(c => `<option value="${c}">${c}</option>`).join('')}</optgroup>`;
          }).join('');
          const coveredCats = new Set((window._PHARMA_CATEGORIES || []).flatMap(g => g.items));
          const leftoverCats = [...allProductCats].filter(c => !coveredCats.has(c)).sort();
          const leftoversOptGroup = leftoverCats.length > 0 ? `<optgroup label="Autres">${leftoverCats.map(c => `<option value="${c}">${c}</option>`).join('')}</optgroup>` : '';
          return builtOptions + leftoversOptGroup;
        })()}
      </select>
      <select id="stock-filter-form" class="filter-select" onchange="filterStock()">
        <option value="">Toutes les formes</option>
        ${[...new Set(products.map(p => (p.form || p.forme || '').trim()).filter(Boolean))].sort().map(f => `<option value="${f}">${f}</option>`).join('')}
      </select>
      <select id="stock-sort" class="filter-select" onchange="filterStock()">
        <option value="alpha-asc" selected>De A à Z</option>
        <option value="alpha-desc">De Z à A</option>
        <option value="">Tri par ordre d'ajout</option>
      </select>
    </div>

    <div id="stock-table-container"></div>
  `;

  window._stockData = stockData;
  stockDiagnostics(allProducts, stockAll, lots);
  renderStockTable(stockData);

  document.getElementById('stock-search')?.focus();

  if (!document.getElementById('scroll-float-btns')) {
    const scrollWidget = document.createElement('div');
    scrollWidget.id = 'scroll-float-btns';
    scrollWidget.innerHTML = `
      <button onclick="window.scrollTo({top:0,behavior:'smooth'})" style="width:40px;height:40px;border-radius:50%;border:none;background:var(--primary);color:white;cursor:pointer;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 8px rgba(0,0,0,.2)"><i data-lucide='chevron-up'></i></button>
      <button onclick="window.scrollTo({top:document.body.scrollHeight,behavior:'smooth'})" style="width:40px;height:40px;border-radius:50%;border:none;background:var(--primary);color:white;cursor:pointer;display:flex;align-items:center;justify-content:center;box-shadow:0 2px 8px rgba(0,0,0,.2)"><i data-lucide='chevron-down'></i></button>
    `;
    scrollWidget.style.cssText = 'position:fixed;bottom:24px;right:24px;display:flex;flex-direction:column;gap:8px;z-index:999';
    document.body.appendChild(scrollWidget);
    if (window.lucide) lucide.createIcons();
  }
  Router.onLeave(() => {
    const el = document.getElementById('scroll-float-btns');
    if (el) el.remove();
  });
}

function filterStock() {
  const search = (document.getElementById('stock-search')?.value || '').toLowerCase();
  const status = document.getElementById('stock-filter-status')?.value || '';
  const location = document.getElementById('stock-filter-location')?.value || '';
  const category = document.getElementById('stock-filter-category')?.value || '';
  const form = document.getElementById('stock-filter-form')?.value || '';
  const sort = document.getElementById('stock-sort')?.value || 'alpha-asc';

  let data = window._stockData || [];

  if (search) data = data.filter(p =>
    p.name.toLowerCase().includes(search) ||
    (p.dci || '').toLowerCase().includes(search) ||
    (p.code || '').toLowerCase().includes(search)
  );

  if (category) data = data.filter(p => p.category === category);
  if (form) data = data.filter(p => (p.form || p.forme || '').trim() === form);

  if (status === 'rupture') data = data.filter(p => p.matchesRupture);
  else if (status === 'confirmed') data = data.filter(p => p.confirmedZero);
  else if (status === 'uninitialized') data = data.filter(p => p.uninitialized);
  else if (status === 'low') data = data.filter(p => p.currentStock > 0 && p.currentStock <= p.minStock);
  else if (status === 'ok') data = data.filter(p => p.currentStock > p.minStock);
  else if (status === 'instock') data = data.filter(p => p.currentStock > 0);
  else if (status === 'mismatch') data = data.filter(p => p.stockMismatch || p.noLot);
  else if (status === 'expiry' || status === 'expired') data = data.filter(p => matchesExpiry(p, status));

  if (location === 'rayon') data = data.filter(p => p.qtyRayon > 0);
  else if (location === 'reserve') data = data.filter(p => p.qtyReserve > 0);
  
  // Sorting
  if (sort === 'alpha' || sort === 'alpha-asc') {
    data.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
  } else if (sort === 'alpha-desc') {
    data.sort((a, b) => (b.name || '').localeCompare(a.name || ''));
  }

  renderStockTable(data);
}

// Réinitialise tous les filtres de la page Stock (clic sur la puce
// "Produits") — remet la vue sur le catalogue complet.
function resetStockFilters() {
  const searchEl = document.getElementById('stock-search');
  const statusEl = document.getElementById('stock-filter-status');
  const locationEl = document.getElementById('stock-filter-location');
  const categoryEl = document.getElementById('stock-filter-category');
  const formEl = document.getElementById('stock-filter-form');
  if (searchEl) searchEl.value = '';
  if (statusEl) statusEl.value = '';
  if (locationEl) locationEl.value = '';
  if (categoryEl) categoryEl.value = '';
  if (formEl) formEl.value = '';
  filterStock();
}
window.resetStockFilters = resetStockFilters;

function renderStockTable(data) {
  const container = document.getElementById('stock-table-container');
  if (!container) return;

  // Pagination
  const PAGE_SIZE = 100;
  window._filteredStock = data;
  window._stockPage = window._stockPage || 1;
  if (data !== window._lastFilteredStock) {
    window._stockPage = 1;
    window._lastFilteredStock = data;
  }
  const totalPages = Math.max(1, Math.ceil(data.length / PAGE_SIZE));
  if (window._stockPage > totalPages) window._stockPage = totalPages;
  const start = (window._stockPage - 1) * PAGE_SIZE;
  const pageData = data.slice(start, start + PAGE_SIZE);

  const columns = [
    { label: 'Code', key: 'code', render: r => `<code class="code-tag">${r.code}</code>` },
    {
      label: 'Médicament', render: r => `
      <div class="product-name-cell">
        <strong>${r.name}</strong>
        <span class="text-muted text-sm">${r.dci || r.brand || ''}</span>
      </div>` },
    { label: 'Catégorie', render: r => `<span class="category-tag">${r.category}</span>` },
    { label: 'Stock physique et disponibilité', render: r => {
      if (r.uninitialized) return '<span class="badge badge-neutral">Sans stock initial</span>';
      const alert = r.waiting ? 'Mouvement en attente' : r.syncConflict ? 'Conflit de synchronisation'
        : r.invalid ? 'Lot invalide' : r.isolated ? 'Ancien solde hors lots isolés'
        : r.noLot ? 'Lot à identifier' : r.stockMismatch ? 'Écart à compter' : '';
      const status = alert ? '<span class="badge badge-warning">'+alert+'</span><br>' : '';
      const available = r.stockMismatch || r.noLot ? 'Vérification requise' : 'Rayon disponible ' + r.available;
      return status + 'Solde ' + (Number.isSafeInteger(r.currentStock) ? r.currentStock : 'à vérifier') +
        ' · Lots physiques ' + (r.invalid ? 'à vérifier' : r.lotSum) + '<br>' +
        '<small>'+available+' · Réserve active '+r.qtyReserve+'<br>Bloqués '+r.blocked+' · Rappelés '+r.recalled+'</small>';
    } },
    { label: 'Min. Seuil', key: 'minStock' },
    { label: 'Lots actifs', render: r => `<span class="text-center">${r.lots.length}</span>` },
    {
      label: 'Prochaine Exp.', render: r => {
        if (r.nextLotExpiry) return UI.expiryBadge(r.nextLotExpiry);
        const date = StockLedger.expiryDay(r.expiryDate);
        return (r.currentStock > 0 && date) ? UI.expiryBadge(date) : '—';
      }
    },
    { label: 'Prix Vente', render: r => UI.formatCurrency(r.salePrice) },
    { label: 'Rx', render: r => r.requiresPrescription ? '<span class="badge badge-warning">Rx</span>' : '<span class="badge badge-neutral">OTC</span>' },
    {
      label: 'Actions', render: r => `
      <div class="actions-cell">
        <button class="btn btn-xs btn-primary" onclick="viewProductLots(${r.id})" title="Voir les lots"><i data-lucide="package"></i></button>
        <button class="btn btn-xs btn-secondary" onclick="showStockMovements(${r.id})" title="Mouvements"><i data-lucide="clipboard-list"></i></button>
        ${Auth.can('inventory_adjust') || Auth.can('stock_adjust') || DB.AppState.currentUser?.role === 'admin' ? `<button class="btn btn-xs btn-warning" onclick="showAdjustStock(${r.id})" title="Ajuster le stock"><i data-lucide="pencil"></i></button>` : ''}
        ${r.stockMismatch && !r.invalid && DB.AppState.currentUser?.role === 'admin' && Auth.can('stock_adjust') ? `<button class="btn btn-xs btn-danger" onclick="showReconcileStock(${r.id})" title="Corriger l'écart (aligner sur les lots)"><i data-lucide="scale"></i></button>` : ''}
        ${r.noLot && DB.AppState.currentUser?.role === 'admin' && Auth.can('stock_adjust') ? `<button class="btn btn-xs btn-danger" onclick="showDeclareLotForStock(${r.id})" title="Déclarer un lot pour ce stock"><i data-lucide="package-plus"></i></button>` : ''}
        ${r.invalid && DB.AppState.currentUser?.role === 'admin' && Auth.can('stock_adjust') ? `<button class="btn btn-xs btn-danger" onclick="showFixInvalidLots(${r.id})" title="Corriger les lots invalides"><i data-lucide="wrench"></i></button>` : ''}
        ${Auth.can('products_edit') ? `<button class="btn btn-xs btn-ghost" onclick="editProduct(${r.id})" title="Modifier"><i data-lucide="edit-3"></i></button>` : ''}
      </div>` },
  ];

  UI.table(container, columns, pageData, {
    emptyMessage: 'Aucun produit trouvé',
    emptyIcon: 'package',
    paginate: false
  });

  // Pagination controls
  const pagDiv = document.createElement('div');
  pagDiv.style.cssText = 'display:flex;justify-content:space-between;align-items:center;padding:16px 0;gap:12px;flex-wrap:wrap;';
  pagDiv.innerHTML = `
    <span style="font-size:13px;color:var(--text-muted)">${data.length.toLocaleString()} produits — Page ${window._stockPage}/${totalPages}</span>
    <div style="display:flex;gap:8px;">
      <button class="btn btn-secondary btn-sm" ${window._stockPage <= 1 ? 'disabled' : ''} onclick="window._stockPage--;renderStockTable(window._filteredStock)">◀ Précédent</button>
      <button class="btn btn-secondary btn-sm" ${window._stockPage >= totalPages ? 'disabled' : ''} onclick="window._stockPage++;renderStockTable(window._filteredStock)">Suivant ▶</button>
    </div>
  `;
  container.appendChild(pagDiv);
  if (window.lucide) lucide.createIcons();
}

async function viewProductLots(productId) {
  if (window.Auth && !Auth.can('stock_view') && !Auth.can('stock_view_expiry') && DB.AppState.currentUser?.role !== 'admin') {
    UI.toast('⛔ Vous n\'avez pas la permission de consulter les lots de ce produit.', 'error', 4000);
    return;
  }
  const [product, lots, stock] = await Promise.all([
    DB.dbGet('products', productId),
    DB.dbGetAll('lots', 'productId', productId),
    DB.dbGetAll('stock', 'productId', productId),
  ]);

  let qtyRayon = 0, qtyReserve = 0;
  lots.forEach(l => {
    if (l.status === 'active') {
      if (!l.location || l.location === 'rayon') qtyRayon += (l.quantity || 0);
      else qtyReserve += (l.quantity || 0);
    }
  });

  const headerHtml = `
    <div style="display:flex;gap:20px;margin-bottom:15px;background:var(--surface-2);padding:10px;border-radius:8px;">
      <div><span class="text-muted">Lots actifs :</span> <strong>${qtyRayon + qtyReserve}</strong></div>
      <div><span class="text-muted"><i data-lucide="layout-grid" style="width:14px;height:14px"></i> En Rayon:</span> <strong class="text-success">${qtyRayon}</strong></div>
      <div><span class="text-muted"><i data-lucide="box" style="width:14px;height:14px"></i> En Réserve:</span> <strong class="text-warning">${qtyReserve}</strong></div>
    </div>
  `;

  const lotsHTML = lots.length === 0 ? '<p class="text-muted text-center">Aucun lot enregistré</p>' : `
    ${headerHtml}
    <table class="data-table">
      <thead>
        <tr><th>N° Lot</th><th>Emplacement</th><th>Facture Réf.</th><th>Quantité</th><th>Expiration</th><th>Action</th></tr>
      </thead>
      <tbody>
        ${lots.map(l => {
          const isRayon = (!l.location || l.location === 'rayon');
          return `
          <tr>
            <td><code>${l.lotNumber}</code></td>
            <td>${isRayon ? '<span class="badge badge-success"><i data-lucide="layout-grid" style="width:12px;height:12px"></i> Rayon</span>' : '<span class="badge badge-warning"><i data-lucide="box" style="width:12px;height:12px"></i> Réserve</span>'}</td>
            <td>${l.invoiceRef ? `<span class="badge badge-neutral" style="font-size:10px;"><i data-lucide="file-text" style="width:12px;height:12px"></i> ${l.invoiceRef}</span>` : '—'}</td>
            <td><strong>${l.quantity}</strong> / ${l.initialQuantity}</td>
            <td>${UI.expiryBadge(l.expiryDate)}</td>
            <td>
              ${(!isRayon && l.quantity > 0 && l.status === 'active' && (Auth.can('stock_adjust') || DB.AppState.currentUser?.role === 'admin')) ? `<button class="btn btn-xs btn-primary" onclick="initTransferLot(${l.id})"><i data-lucide="arrow-right-left"></i> Transférer</button>` : '—'}
            </td>
          </tr>`;
        }).join('')}
      </tbody>
    </table>`;

  UI.modal(`<i data-lucide="package" class="modal-icon-inline"></i> Lots — ${product?.name}`, lotsHTML, { size: 'large' });
  if (window.lucide) lucide.createIcons();
}

window.initTransferLot = async function(lotId) {
  if (window.Auth && !Auth.can('stock_adjust') && DB.AppState.currentUser?.role !== 'admin') {
    UI.toast('⛔ Vous n\'avez pas la permission de transférer du stock.', 'error', 4000);
    return;
  }
  const lot = await DB.dbGet('lots', lotId);
  if (!lot) return;
  
  const formHTML = `
    <div class="info-box" style="margin-bottom:15px;">
      Transférer le stock du lot <strong>${lot.lotNumber}</strong> de la <span class="badge badge-warning">Réserve</span> vers le <span class="badge badge-success">Rayon</span>.
      <br><br>Stock disponible dans ce carton : <strong>${lot.quantity}</strong>
    </div>
    <div class="form-group">
      <label>Quantité à transférer en rayon</label>
      <input type="number" id="transfer-qty" class="form-control" max="${lot.quantity}" min="1" value="${lot.quantity}" required>
    </div>
  `;

  UI.modal('Transférer en Rayon', formHTML, {
    footer: `
      <button class="btn btn-secondary" onclick="UI.closeModal()">Annuler</button>
      <button class="btn btn-primary" onclick="submitTransferLot(${lot.id}, this)"><i data-lucide="check"></i> Valider le Transfert</button>
    `
  });
  if (window.lucide) lucide.createIcons();
};

// Transfert groupé de TOUS les lots actifs en réserve vers le rayon — même
// principe que submitTransferLot() (transfert total, flip location, pas de
// fusion entre lots pour garder la traçabilité par lot), appliqué à tous les
// lots en une seule opération. Utile notamment après un import Stock CSV
// sans colonne Emplacement/Location, qui place tout en réserve par défaut
// (des centaines de lots à transférer un par un sinon).
window.bulkTransferAllToRayon = async function() {
  if (window.Auth && !Auth.can('stock_adjust') && DB.AppState.currentUser?.role !== 'admin') {
    UI.toast('⛔ Vous n\'avez pas la permission de transférer du stock.', 'error', 4000);
    return;
  }

  const {products, lots} = await DB.readSnapshot(['products', 'lots']);
  const candidates = reserveLotsForTransfer(products, lots);
  if (candidates.length === 0) {
    UI.toast('Aucun lot en réserve à transférer.', 'info');
    return;
  }

  const ok = await UI.confirm(
    `Transférer ${candidates.length} lot(s) de la réserve vers le rayon ?\n\n` +
    `Chaque lot garde sa quantité et son numéro de lot — seul son emplacement change. ` +
    `Le stock total affiché pour chaque produit ne change pas.\n\nContinuer ?`
  );
  if (!ok) return;

  window._bulkRepairInProgress = true; // pause aussi _softRefreshStock pendant l'opération
  UI.showLoader(`Transfert de ${candidates.length} lot(s)...`, 120000);
  let transferred = 0, errors = 0;
  try {
    for (let i = 0; i < candidates.length; i++) {
      const lot = candidates[i];
      try {
        await StockLedger.transfer(lot, lot.quantity);
        transferred++;
      } catch (e) {
        console.warn('[BulkTransfer] Erreur lot ' + lot.id + ':', e);
        errors++;
      }
      if (i % 20 === 0) await new Promise(r => setTimeout(r, 0));
    }
  } finally {
    UI.hideLoader();
    window._bulkRepairInProgress = false;
  }

  UI.toast(
    `${transferred} lot(s) transféré(s) vers le rayon` +
    (errors > 0 ? `, ${errors} erreur(s) — voir la console` : '') + '.',
    errors > 0 ? 'warning' : 'success', 6000
  );

  if (navigator.onLine && typeof DB.syncToSupabase === 'function') {
    DB.syncToSupabase().catch(() => {});
  }

  Router.navigate('stock');
};

window.submitTransferLot = async function(lotId, btn) {
  if (window.Auth && !Auth.can('stock_adjust') && DB.AppState.currentUser?.role !== 'admin') {
    UI.toast('⛔ Action non autorisée.', 'error', 4000);
    return;
  }
  const qtyInput = document.getElementById('transfer-qty');
  if (!qtyInput || !qtyInput.checkValidity()) { qtyInput?.reportValidity(); return; }
  
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<i class="lucide-loader"></i> Transfert...';
  }

  const transferQty = parseInt(qtyInput.value);
  try {
    const lot = await DB.dbGet('lots', lotId);
    if (!lot || transferQty > lot.quantity || transferQty <= 0) {
      UI.toast('Quantité invalide', 'error');
      return;
    }

    await StockLedger.transfer(lot, transferQty);

    UI.toast('Transfert effectué avec succès', 'success');
    await viewProductLots(lot.productId); // Rafraîchit directement le contenu de la modale sans la fermer
  } catch(e) {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i data-lucide="check"></i> Valider le Transfert';
    }
    UI.toast('Erreur de transfert', 'error');
    console.error(e);
  }
};

async function showStockMovements(productId) {
  if (window.Auth && !Auth.can('stock_view_exits_history') && DB.AppState.currentUser?.role !== 'admin') {
    UI.toast('⛔ Vous n\'avez pas la permission de consulter l\'historique des mouvements.', 'error', 4000);
    return;
  }
  const [product, movements] = await Promise.all([
    DB.dbGet('products', productId),
    DB.dbGetAll('movements', 'productId', productId),
  ]);

  const sorted = movements.sort((a, b) => new Date(b.date) - new Date(a.date)).slice(0, 30);

  const movHTML = sorted.length === 0 ? '<p class="text-muted text-center">Aucun mouvement</p>' : `
    <table class="data-table">
      <thead><tr><th>Date</th><th>Type</th><th>Quantité</th><th>Réf.</th><th>Note</th></tr></thead>
      <tbody>
        ${sorted.map(m => `
          <tr>
            <td>${UI.formatDate(m.date)}</td>
            <td><span class="badge badge-${m.type === 'ENTRY' ? 'success' : 'warning'}">${m.type === 'ENTRY' ? '<i data-lucide="arrow-up"></i> Entrée' : '<i data-lucide="arrow-down"></i> Sortie'}</span></td>
            <td class="${m.quantity > 0 ? 'text-success' : 'text-danger'} font-bold">${m.quantity > 0 ? '+' : ''}${m.quantity}</td>
            <td><code class="code-tag">${m.reference || m.lotNumber || '—'}</code></td>
            <td class="text-muted">${m.note || '—'}</td>
          </tr>`).join('')}
      </tbody>
    </table>`;

  UI.modal(`<i data-lucide="clipboard-list" class="modal-icon-inline"></i> Mouvements — ${product?.name}`, movHTML, { size: 'large' });
  if (window.lucide) lucide.createIcons();
}

function renderStockEntry() {
  const products = window._stockData || [];
  const formHTML = `
    <form id="stock-entry-form" class="form-grid">
      <div class="form-group">
        <label>Produit *</label>
        <input type="text" id="stock-entry-product-search" class="form-control" placeholder="Tapez pour chercher un produit..." autocomplete="off" oninput="filterStockEntryProducts(this.value)">
        <input type="hidden" name="productId" id="stock-entry-product-id" required>
        <div id="stock-entry-product-results" style="max-height:180px;overflow-y:auto;border:1px solid var(--border);border-radius:8px;display:none;margin-top:4px;background:var(--surface);"></div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label>N° Lot (Optionnel)</label>
          <input type="text" name="lotNumber" class="form-control" placeholder="LOT-2024-XXX">
        </div>
        <div class="form-group">
          <label>Quantité reçue *</label>
          <input type="number" name="quantity" class="form-control" min="1" required>
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label>Date de fabrication</label>
          <input type="date" name="manufactureDate" class="form-control">
        </div>
        <div class="form-group">
          <label>Date d'expiration *</label>
          <input type="date" name="expiryDate" class="form-control">
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label>N° Facture (Optionnel)</label>
          <input type="text" name="invoiceNumber" class="form-control" placeholder="Ex: F-2024-001" oninput="if(this.value.trim()){document.getElementById('stock-entry-location').value='reserve';}">
        </div>
        <div class="form-group">
          <label>Fournisseur</label>
          <input type="text" name="supplier" class="form-control" placeholder="Nom du fournisseur">
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label>Prix d'achat unitaire</label>
          <input type="number" name="purchasePrice" class="form-control" placeholder="0 GNF">
        </div>
        <div class="form-group">
          <label>Prix de vente unitaire</label>
          <input type="number" name="salePrice" class="form-control" placeholder="0 GNF">
        </div>
      </div>
      <div class="form-row">
        <div class="form-group">
          <label>Emplacement *</label>
          <select name="location" id="stock-entry-location" class="form-control" required>
            <option value="rayon">Rayon (Produit en vitrine/étagère)</option>
            <option value="reserve">Réserve (Dans son carton)</option>
          </select>
        </div>
        <div class="form-group">
          <label>Note</label>
          <input type="text" name="note" class="form-control" placeholder="Observations...">
        </div>
      </div>
    </form>
  `;

  const modal = UI.modal('<i data-lucide="plus-circle" class="modal-icon-inline"></i> Entrée Stock', formHTML, {
    footer: `
      <button class="btn btn-secondary" onclick="UI.closeModal()">Annuler</button>
      <button class="btn btn-primary" onclick="submitStockEntry()"><i data-lucide="check"></i> Enregistrer l'entrée</button>
    `
  });
  if (window.lucide) lucide.createIcons();
}

// Même chemin pour une ligne CSV et une entrée manuelle. Une facture liée
// n'est écrite que si le lot, le mouvement et le solde ont été validés.
async function recordStockEntry(item, newProduct, invoice, invoiceDetails) {
  const pid = item.productId;
  return StockLedger.commit([pid], ctx => {
    if (newProduct) ctx.add('products', newProduct);
    let doc = null;
    if (invoiceDetails) {
      const base = invoice ? ctx.get('invoices', invoice.id) : invoiceDetails;
      if (base.status !== 'validated' || base.paid || base.supplierId && invoiceDetails.supplierId && base.supplierId !== invoiceDetails.supplierId) {
        throw new Error('Facture incompatible, déjà payée ou en brouillon.');
      }
      const line = { ...item, productName: ctx.product(pid).name, total: item.quantity * item.unitPrice };
      const data = { ...base, items: [...(base.items || []), line], totalAmount: Number(base.totalAmount || 0) + line.total };
      doc = invoice ? ctx.put('invoices', data) : ctx.add('invoices', data);
    }
    if (item.quantity > 0) StockLedger.purchase(ctx, item, doc, { note: item.note || 'Entrée stock' });
    return doc;
  }, { stores: ['invoices'], records: invoice ? [['invoices', invoice.id]] : [] });
}

async function submitStockEntry() {
  return StockLedger.once('stock-entry', async () => {
    const form = document.getElementById('stock-entry-form');
    if (!form?.checkValidity()) { form?.reportValidity(); return; }
    const data = Object.fromEntries(new FormData(form));
    try {
      const quantity = StockLedger.quantity(data.quantity);
      const name = document.getElementById('stock-entry-product-search').value.trim();
      let productId = Number(data.productId);
      const purchasePrice = Number(data.purchasePrice || 0);
      const salePrice = Number(data.salePrice || 0);
      let newProduct;
      if (!productId) {
        if (!name) throw new Error('Choisissez un médicament.');
        const existing = (await DB.dbGetAll('products')).some(p => StockLedger.key(p.name) === StockLedger.key(name));
        if (existing) throw new Error('Ce médicament existe déjà. Sélectionnez sa fiche dans la liste.');
        if (!await UI.confirm('Créer un nouveau médicament « ' + name + ' » avec ' + quantity + ' unités ?')) return;
        productId = StockLedger.id();
        newProduct = { id: productId, name, code: 'AUTO-' + productId, category: 'Non classé',
          status: 'active', requiresPrescription: false, purchasePrice, salePrice: salePrice || purchasePrice * 1.3 };
      }
      const invoiceNumber = data.invoiceNumber?.trim();
      let invoice, details;
      if (invoiceNumber) {
        const suppliers = await DB.dbGetAll('suppliers');
        const supplier = suppliers.find(s => StockLedger.key(s.name) === StockLedger.key(data.supplier));
        const matches = (await DB.dbGetAll('invoices')).filter(i => StockLedger.key(i.invoiceNumber) === StockLedger.key(invoiceNumber));
        if (matches.length > 1) throw new Error('Plusieurs factures avec ce numéro. Vérifiez le fournisseur.');
        invoice = matches[0];
        details = { id: StockLedger.id(), invoiceNumber, supplierId: supplier?.id || null,
          supplierName: data.supplier || 'Inconnu', date: StockLedger.today(), status: 'validated', createdAt: Date.now() };
      }
      await recordStockEntry({ productId, quantity, unitPrice: purchasePrice, salePrice,
        location: data.location, expiryDate: data.expiryDate, manufactureDate: data.manufactureDate,
        lotNumber: data.lotNumber, note: data.note }, newProduct, invoice, details);
      await DB.writeAudit('STOCK_ENTRY', 'stock', productId, data);
      UI.closeModal();
      UI.toast('Entrée stock enregistrée', 'success');
      Router.navigate('stock');
    } catch (err) { UI.toast('Entrée refusée — ' + err.message, 'error', 7000); }
  });
}

async function editProduct(productId) {
  if (typeof editProductForm === 'function') {
    editProductForm(productId);
  } else {
    UI.toast('Module d\'édition non disponible', 'warning');
  }
}

/**
 * Ajustement rapide du stock par l'admin — tracé dans l'audit
 */
async function showAdjustStock(productId) {
  try {
    if (!DB.AppState.currentUser || (!Auth.can('stock_adjust') && !Auth.can('inventory_adjust') && DB.AppState.currentUser.role !== 'admin')) {
      UI.toast('Vous n\'avez pas la permission d\'ajuster le stock', 'error');
      return;
    }
    var product = await DB.dbGet('products', productId);
    if (!product) { UI.toast('Produit introuvable', 'error'); return; }

    var stockAll = await DB.dbGetAll('stock');
    var currentStock = stockAll.find(function(s) { return s.productId === productId; });
    var currentQty = currentStock ? (currentStock.quantity || 0) : 0;

    UI.modal('<i data-lucide="pencil" class="modal-icon-inline"></i> Ajuster le Stock', `
      <form id="adjust-stock-form" class="form-grid">
        <div class="rx-detail-card" style="margin-bottom:16px">
          <h4>${product.name}</h4>
          <div class="detail-row"><span>Code</span><span><code>${product.code || '—'}</code></span></div>
          <div class="detail-row"><span>Stock actuel</span><span><strong>${currentQty}</strong> ${product.unit || 'bo\u00eete(s)'}</span></div>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>Nouvelle quantit\u00e9 *</label>
            <input type="number" name="newQty" class="form-control" value="${currentQty}" min="0" required
              oninput="var d=parseInt(this.value||0)-${currentQty};var e=document.getElementById(\'adjust-diff\');if(e){e.textContent=(d>0?\'+\':\'\')+d;e.className=d===0?\'text-muted\':d>0?\'text-success\':\'text-danger\'}">
          </div>
          <div class="form-group">
            <label>Diff\u00e9rence</label>
            <div style="padding:10px;font-size:24px;font-weight:700;text-align:center" id="adjust-diff" class="text-muted">0</div>
          </div>
        </div>
        <div class="form-group">
          <label>Raison de l\'ajustement *</label>
          <select name="reason" class="form-control" required>
            <option value="">— Choisir —</option>
            <option value="Installation initiale">Installation initiale (mise en place)</option>
            <option value="Correction inventaire">Correction apr\u00e8s inventaire</option>
            <option value="Casse/P\u00e9rim\u00e9">Casse ou produit p\u00e9rim\u00e9</option>
            <option value="Vol/Perte">Vol ou perte constat\u00e9e</option>
            <option value="Retour fournisseur">Retour fournisseur</option>
            <option value="Erreur de saisie">Correction d\'erreur de saisie</option>
            <option value="Autre">Autre</option>
          </select>
        </div>
        <div class="form-group">
          <label>D\u00e9tail / Commentaire</label>
          <textarea name="comment" class="form-control" rows="2" placeholder="Pr\u00e9cisez si n\u00e9cessaire..."></textarea>
        </div>
      </form>
    `, {
      footer: `
        <button class="btn btn-secondary" onclick="UI.closeModal()">Annuler</button>
        <button class="btn btn-primary" onclick="submitAdjustStock(${productId}, ${currentQty})"><i data-lucide="check"></i> Appliquer</button>
      `
    });
    if (window.lucide) lucide.createIcons();
  } catch (err) {
    UI.toast('Erreur : ' + (err.message || err), 'error');
  }
}

async function submitAdjustStock(productId, oldQty) {
  try {
    // ── Contrôle de permission ──
    const isAdmin = DB.AppState.currentUser?.role === 'admin';
    const canAdjust = Auth.can('stock_exit') || Auth.can('stock_adjust');
    if (!DB.AppState.currentUser || (!isAdmin && !canAdjust)) {
      UI.toast('⛔ Permission refusée — Vous n\'avez pas le droit d\'ajuster le stock.', 'error'); return;
    }
    var form = document.getElementById('adjust-stock-form');
    if (!form || !form.checkValidity()) { if (form) form.reportValidity(); return; }
    var data = Object.fromEntries(new FormData(form));
    var newQty = StockLedger.quantity(data.newQty, true);
    var diff = newQty - oldQty;

    if (diff === 0) { UI.toast('Aucun changement d\u00e9tect\u00e9', 'info'); UI.closeModal(); return; }
    if (!data.reason) { UI.toast('Veuillez s\u00e9lectionner une raison', 'warning'); return; }

    await StockLedger.commit([productId], ctx => {
      ctx.adjust(productId, oldQty, newQty, {
        subType: 'ADMIN_ADJUSTMENT', reference: 'ADJ-' + StockLedger.id(),
        note: data.reason + (data.comment ? ' — ' + data.comment : '')
      });
    });

    // Tracer dans l'audit
    await DB.writeAudit('ADMIN_STOCK_ADJUST', 'stock', productId, {
      oldQty: oldQty,
      newQty: newQty,
      diff: diff,
      reason: data.reason,
      comment: data.comment || '',
      adjustedBy: DB.AppState.currentUser.name || DB.AppState.currentUser.username
    });

    UI.closeModal();
    UI.toast('Stock ajust\u00e9 : ' + oldQty + ' \u2192 ' + newQty + ' (' + (diff > 0 ? '+' : '') + diff + ')', 'success');

    // ⚡ Forcer la synchronisation immédiate vers Supabase (arrière-plan)
    if (navigator.onLine && typeof DB.syncToSupabase === 'function') {
      DB.syncToSupabase().catch(syncErr => {
        console.warn('[AdjustStock] Sync différée :', syncErr.message || syncErr);
      });
    }

    Router.navigate('stock');
  } catch (err) {
    UI.toast('Erreur ajustement : ' + (err.message || err), 'error');
  }
}
// Corrige un écart solde/lots en alignant le solde affiché sur la somme des
// lots physiques — jamais l'inverse, et jamais automatiquement : réservé à un
// administrateur avec le droit stock_adjust, justification obligatoire. Le
// primitif StockLedger.reconcile() recalcule lui-même la somme des lots au
// moment de l'écriture (pas la valeur affichée ici, potentiellement
// périmée) et refuse si elle a changé entre-temps.
async function showReconcileStock(productId) {
  try {
    if (DB.AppState.currentUser?.role !== 'admin' || !Auth.can('stock_adjust')) {
      UI.toast('Seul un administrateur avec le droit d\'ajustement de stock peut corriger un écart.', 'error');
      return;
    }
    const [product, stockAll, lotsAll, settingsAll, movementsForProduct] = await Promise.all([
      DB.dbGet('products', productId),
      DB.dbGetAll('stock'),
      DB.dbGetAll('lots'),
      DB.dbGetAll('settings'),
      DB.dbGetAll('movements', 'productId', productId),
    ]);
    if (!product) { UI.toast('Produit introuvable', 'error'); return; }

    const describe = StockLedger.stockIndex(stockAll, lotsAll);
    const row = describe(product);
    if (!row.stockMismatch || row.invalid) {
      UI.toast(row.invalid ? 'Un lot de ce produit est invalide — corrigez-le d\'abord dans Voir les lots.' : 'Ce produit n\'a pas d\'écart à corriger.', 'info');
      return;
    }

    const stockRow = stockAll.find(s => s.productId === productId);
    window._reconcileSnapshot = {
      productId,
      stockId: stockRow ? stockRow.id : null,
      lotIds: row.lots.map(l => l.id),
      target: row.lotSum,
      before: row.currentStock,
      project: String(settingsAll.find(s => s.key === 'supabase_url')?.value || '').trim().replace(/\/+$/, ''),
      movementCount: movementsForProduct.length,
    };

    UI.modal('<i data-lucide="scale" class="modal-icon-inline"></i> Corriger l\'écart de stock', `
      <form id="reconcile-stock-form" class="form-grid">
        <div class="rx-detail-card" style="margin-bottom:16px">
          <h4>${product.name}</h4>
          <div class="detail-row"><span>Code</span><span><code>${product.code || '—'}</code></span></div>
          <div class="detail-row"><span>Solde actuel</span><span><strong>${Number.isSafeInteger(row.currentStock) ? row.currentStock : 'absent'}</strong></span></div>
          <div class="detail-row"><span>Somme des lots physiques</span><span><strong>${row.lotSum}</strong></span></div>
          <div class="detail-row"><span>Lots actifs</span><span>${row.lots.length}</span></div>
        </div>
        <div class="info-box-small" style="margin-bottom:12px">
          <i data-lucide="alert-triangle"></i>
          Cette action aligne uniquement le solde affiché (${Number.isSafeInteger(row.currentStock) ? row.currentStock : 'absent'} → ${row.lotSum}).
          Elle ne modifie aucun lot. Vérifiez d'abord que les lots reflètent bien un comptage ou une pièce réelle avant de confirmer — une correction ne peut pas être annulée automatiquement.
        </div>
        <div class="form-group">
          <label>Justification *</label>
          <textarea name="note" class="form-control" rows="3" required placeholder="Ex : comptage physique du 20/12, pièce de réception BC-..., etc."></textarea>
        </div>
      </form>
    `, {
      footer: `
        <button class="btn btn-secondary" onclick="UI.closeModal()">Annuler</button>
        <button class="btn btn-danger" onclick="submitReconcileStock(${productId})"><i data-lucide="check"></i> Corriger</button>
      `
    });
    if (window.lucide) lucide.createIcons();
  } catch (err) {
    UI.toast('Erreur : ' + (err.message || err), 'error');
  }
}
window.showReconcileStock = showReconcileStock;

async function submitReconcileStock(productId) {
  try {
    const snap = window._reconcileSnapshot;
    if (!snap || snap.productId !== productId) { UI.toast('Rouvrez la fiche avant de corriger.', 'error'); return; }
    if (DB.AppState.currentUser?.role !== 'admin' || !Auth.can('stock_adjust')) {
      UI.toast('⛔ Permission refusée.', 'error'); return;
    }
    const form = document.getElementById('reconcile-stock-form');
    if (!form || !form.checkValidity()) { if (form) form.reportValidity(); return; }
    const data = Object.fromEntries(new FormData(form));
    if (!data.note || !data.note.trim()) { UI.toast('La justification est obligatoire.', 'warning'); return; }
    const note = data.note.trim();

    const review = {
      verify(ctx) {
        if (ctx.project !== snap.project) throw new Error('La configuration cloud a changé depuis l\'ouverture — rouvrez la fiche.');
      },
      checkQueue(rows) {
        const touched = rows.some(r => r.status === 'stock_pending' && r.operation && Array.isArray(r.operation.changes) && (
          (snap.stockId != null && r.operation.changes.includes('stock:' + snap.stockId)) ||
          snap.lotIds.some(id => r.operation.changes.includes('lots:' + id))
        ));
        if (touched) throw new Error('Une opération sur ce produit est déjà en attente d\'envoi — attendez sa synchronisation avant de corriger.');
      },
      checkScope() { /* le projet cible est déjà vérifié par verify() */ },
      checkHistory(pid, rows) {
        if (pid === productId && rows.length !== snap.movementCount) {
          throw new Error('De nouveaux mouvements sont apparus sur ce produit depuis l\'ouverture — rouvrez la fiche avant de corriger.');
        }
      },
    };

    await StockLedger.commit([productId], ({ reconcile }) => {
      reconcile(productId, snap.target, { note });
    }, { review });

    await DB.writeAudit('STOCK_RECONCILE', 'stock', productId, {
      before: snap.before, after: snap.target, note,
      by: DB.AppState.currentUser.name || DB.AppState.currentUser.username
    });

    window._reconcileSnapshot = null;
    UI.closeModal();
    UI.toast('Écart corrigé : ' + (Number.isSafeInteger(snap.before) ? snap.before : 'absent') + ' → ' + snap.target, 'success');

    if (navigator.onLine && typeof DB.syncToSupabase === 'function') {
      DB.syncToSupabase().catch(e => console.warn('[ReconcileStock] Sync différée :', e.message || e));
    }
    Router.navigate('stock');
  } catch (err) {
    UI.toast('Erreur correction : ' + (err.message || err), 'error');
  }
}
window.submitReconcileStock = submitReconcileStock;

// Rattache un lot à un solde de stock existant qui n'en a aucun (noLot) —
// ne change JAMAIS la quantité : le lot créé reprend exactement le solde
// actuel. StockLedger.regularizeOrphan() refuse si un lot existe déjà, si
// le solde a changé depuis la lecture, ou si la quantité demandée diffère
// du solde réel au moment de l'écriture.
async function showDeclareLotForStock(productId) {
  try {
    if (DB.AppState.currentUser?.role !== 'admin' || !Auth.can('stock_adjust')) {
      UI.toast('Seul un administrateur avec le droit d\'ajustement de stock peut régulariser ce stock.', 'error');
      return;
    }
    const [product, stockAll, lotsAll] = await Promise.all([
      DB.dbGet('products', productId), DB.dbGetAll('stock'), DB.dbGetAll('lots'),
    ]);
    if (!product) { UI.toast('Produit introuvable', 'error'); return; }
    const describe = StockLedger.stockIndex(stockAll, lotsAll);
    const row = describe(product);
    if (!row.noLot) { UI.toast('Ce produit a déjà au moins un lot associé.', 'info'); return; }

    UI.modal('<i data-lucide="package-plus" class="modal-icon-inline"></i> Déclarer un lot pour ce stock', `
      <form id="declare-lot-form" class="form-grid">
        <div class="rx-detail-card" style="margin-bottom:16px">
          <h4>${product.name}</h4>
          <div class="detail-row"><span>Code</span><span><code>${product.code || '—'}</code></span></div>
          <div class="detail-row"><span>Solde existant</span><span><strong>${row.currentStock}</strong></span></div>
        </div>
        <div class="info-box-small" style="margin-bottom:12px">
          <i data-lucide="alert-triangle"></i>
          Ce stock n'a aucun lot pour le justifier — il ne peut donc pas être vendu par lot ni suivi en péremption.
          Cette action crée un lot de <strong>${row.currentStock}</strong> unités pour l'expliquer. Elle ne change pas le solde.
        </div>
        <div class="form-row">
          <div class="form-group">
            <label>N° Lot</label>
            <input type="text" name="lotNumber" class="form-control" placeholder="LOT-...">
          </div>
          <div class="form-group">
            <label>Date d'expiration</label>
            <input type="date" name="expiryDate" class="form-control">
          </div>
        </div>
        <div class="form-group">
          <label>Emplacement</label>
          <select name="location" class="form-control">
            <option value="rayon">Rayon</option>
            <option value="reserve">Réserve</option>
          </select>
        </div>
      </form>
    `, {
      footer: `
        <button class="btn btn-secondary" onclick="UI.closeModal()">Annuler</button>
        <button class="btn btn-danger" onclick="submitDeclareLotForStock(${productId}, ${row.currentStock})"><i data-lucide="check"></i> Créer le lot</button>
      `
    });
    if (window.lucide) lucide.createIcons();
  } catch (err) {
    UI.toast('Erreur : ' + (err.message || err), 'error');
  }
}
window.showDeclareLotForStock = showDeclareLotForStock;

async function submitDeclareLotForStock(productId, expectedQty) {
  return StockLedger.once('declare-lot-' + productId, async () => {
    try {
      if (DB.AppState.currentUser?.role !== 'admin' || !Auth.can('stock_adjust')) {
        UI.toast('⛔ Permission refusée.', 'error'); return;
      }
      const form = document.getElementById('declare-lot-form');
      if (!form) return;
      const data = Object.fromEntries(new FormData(form));

      await StockLedger.commit([productId], ({ regularizeOrphan }) => {
        regularizeOrphan(productId, expectedQty, {
          lotNumber: data.lotNumber?.trim() || '',
          expiryDate: data.expiryDate || '',
          location: data.location || 'rayon',
        });
      });

      await DB.writeAudit('STOCK_REGULARIZE_ORPHAN', 'stock', productId, {
        quantity: expectedQty, lotNumber: data.lotNumber || '', expiryDate: data.expiryDate || '',
        by: DB.AppState.currentUser.name || DB.AppState.currentUser.username
      });

      UI.closeModal();
      UI.toast('Lot créé pour ' + expectedQty + ' unité(s) — solde inchangé.', 'success');

      if (navigator.onLine && typeof DB.syncToSupabase === 'function') {
        DB.syncToSupabase().catch(e => console.warn('[DeclareLot] Sync différée :', e.message || e));
      }
      Router.navigate('stock');
    } catch (err) {
      UI.toast('Erreur : ' + (err.message || err), 'error', 7000);
    }
  });
}
window.submitDeclareLotForStock = submitDeclareLotForStock;

// Attribue une fiche produit à un solde/lot orphelin (identifiant présent dans
// stock/lots mais sans fiche catalogue). Ne change ni le solde ni les lots —
// crée uniquement la fiche manquante, avec l'identifiant déjà porté par ces
// lignes. Réservé aux cas simples (un seul solde, pas d'anomalie numérique) ;
// voir stockDiagnostics() pour le filtre d'éligibilité affiché à l'écran.
async function showClaimOrphanStock(productId) {
  try {
    if (DB.AppState.currentUser?.role !== 'admin' || !Auth.can('stock_adjust')) {
      UI.toast('Seul un administrateur avec le droit d\'ajustement de stock peut créer cette fiche.', 'error');
      return;
    }
    const stockAll = await DB.dbGetAll('stock');
    const stockRows = stockAll.filter(s => s.productId === productId);
    if (stockRows.length !== 1) {
      UI.toast('Ce solde a changé depuis le dernier contrôle — rouvrez Gestion des Stocks.', 'error');
      return;
    }
    const qty = stockRows[0].quantity;

    UI.modal('<i data-lucide="file-plus-2" class="modal-icon-inline"></i> Créer la fiche manquante', `
      <form id="claim-orphan-form" class="form-grid">
        <div class="rx-detail-card" style="margin-bottom:16px">
          <div class="detail-row"><span>Identifiant produit (hérité)</span><span><code>${productId}</code></span></div>
          <div class="detail-row"><span>Solde existant</span><span><strong>${qty}</strong></span></div>
        </div>
        <div class="info-box-small" style="margin-bottom:12px">
          <i data-lucide="alert-triangle"></i>
          Ce solde de <strong>${qty}</strong> unité(s) n'a aucune fiche médicament. Cette action crée la fiche manquante
          sur cet identifiant précis — elle ne déplace ni ne fusionne rien. Vérifiez d'abord, si possible, de quel
          médicament il s'agit réellement (pièce de réception, ancien export, comptage).
        </div>
        <div class="form-group">
          <label>Nom du médicament *</label>
          <input type="text" name="name" class="form-control" required placeholder="Nom exact du médicament">
        </div>
        <div class="form-group">
          <label>Justification *</label>
          <textarea name="note" class="form-control" rows="3" required placeholder="Ex : identifié via la pièce de réception du..., comptage physique du..."></textarea>
        </div>
      </form>
    `, {
      footer: `
        <button class="btn btn-secondary" onclick="UI.closeModal()">Annuler</button>
        <button class="btn btn-danger" onclick="submitClaimOrphanStock(${productId}, ${qty})"><i data-lucide="check"></i> Créer la fiche</button>
      `
    });
    if (window.lucide) lucide.createIcons();
  } catch (err) {
    UI.toast('Erreur : ' + (err.message || err), 'error');
  }
}
window.showClaimOrphanStock = showClaimOrphanStock;

async function submitClaimOrphanStock(productId, expectedQty) {
  return StockLedger.once('claim-orphan-' + productId, async () => {
    try {
      if (DB.AppState.currentUser?.role !== 'admin' || !Auth.can('stock_adjust')) {
        UI.toast('⛔ Permission refusée.', 'error'); return;
      }
      const form = document.getElementById('claim-orphan-form');
      if (!form || !form.checkValidity()) { if (form) form.reportValidity(); return; }
      const data = Object.fromEntries(new FormData(form));
      if (!data.name || !data.name.trim() || !data.note || !data.note.trim()) {
        UI.toast('Le nom et la justification sont obligatoires.', 'warning'); return;
      }

      const review = {
        verify() {}, checkQueue() {}, checkScope() {}, checkHistory() {},
      };
      await StockLedger.commit([productId], ({ claimOrphan }) => {
        claimOrphan(productId, data.name.trim(), expectedQty, { note: data.note.trim() });
      }, { review });

      await DB.writeAudit('STOCK_CLAIM_ORPHAN', 'products', productId, {
        name: data.name.trim(), quantity: expectedQty, note: data.note.trim(),
        by: DB.AppState.currentUser.name || DB.AppState.currentUser.username
      });

      UI.closeModal();
      UI.toast('Fiche « ' + data.name.trim() + ' » créée pour ' + expectedQty + ' unité(s) existante(s).', 'success');

      if (navigator.onLine && typeof DB.syncToSupabase === 'function') {
        DB.syncToSupabase().catch(e => console.warn('[ClaimOrphan] Sync différée :', e.message || e));
      }
      Router.navigate('stock');
    } catch (err) {
      UI.toast('Erreur : ' + (err.message || err), 'error', 7000);
    }
  });
}
window.submitClaimOrphanStock = submitClaimOrphanStock;

// Corrige un ou plusieurs lots numériquement invalides (quantité négative,
// non numérique, ou lot non physique — détruit/retourné — conservant à tort
// une quantité). Utilise StockLedger.fixInvalidLot(), une transaction dédiée
// hors du pipeline habituel : un lot invalide empêche StockLedger.commit() de
// même démarrer sur ce produit (le calcul de la somme des lots échoue avant
// toute autre opération). Correction locale à cette caisse — si elle fait
// apparaître un écart solde/lots, utilisez ensuite "Corriger l'écart" sur ce
// produit, qui se synchronise normalement.
async function showFixInvalidLots(productId) {
  try {
    if (DB.AppState.currentUser?.role !== 'admin' || !Auth.can('stock_adjust')) {
      UI.toast('Seul un administrateur avec le droit d\'ajustement de stock peut corriger un lot.', 'error');
      return;
    }
    const [product, lotsAll] = await Promise.all([DB.dbGet('products', productId), DB.dbGetAll('lots')]);
    if (!product) { UI.toast('Produit introuvable', 'error'); return; }
    const isInvalid = l => !Number.isSafeInteger(l.quantity) || l.quantity < 0 ||
      (!StockLedger.physical(l) && l.quantity > 0);
    const bad = lotsAll.filter(l => l.productId === productId && isInvalid(l));
    if (!bad.length) { UI.toast('Aucun lot invalide sur ce produit.', 'info'); return; }

    UI.modal('<i data-lucide="wrench" class="modal-icon-inline"></i> Corriger les lots invalides', `
      <div class="rx-detail-card" style="margin-bottom:16px">
        <h4>${product.name}</h4>
        <div class="detail-row"><span>Code</span><span><code>${product.code || '—'}</code></span></div>
      </div>
      <div class="info-box-small" style="margin-bottom:12px">
        <i data-lucide="alert-triangle"></i>
        ${bad.length} lot(s) ont une quantité invalide (négative, non numérique, ou un lot détruit/retourné qui garde
        à tort une quantité). Indiquez la quantité réelle (0 si le lot n'existe plus physiquement) pour chacun.
      </div>
      <div id="fix-lot-rows">
        ${bad.map(l => `
          <div class="form-row" style="align-items:flex-end;margin-bottom:10px;border-bottom:1px solid var(--border);padding-bottom:10px">
            <div class="form-group" style="flex:2">
              <label>Lot ${l.lotNumber ? '« ' + l.lotNumber + ' »' : '(sans numéro)'} — statut : ${l.status || '—'}</label>
              <div class="text-muted text-sm">Quantité actuelle enregistrée : <code>${JSON.stringify(l.quantity)}</code></div>
            </div>
            <div class="form-group">
              <label>Quantité réelle *</label>
              <input type="number" class="form-control" id="fix-lot-qty-${l.id}" min="0" value="${!StockLedger.physical(l) ? 0 : ''}" required>
            </div>
            <div class="form-group">
              <button type="button" class="btn btn-sm btn-danger" onclick="submitFixInvalidLot(${l.id}, ${productId})">Corriger ce lot</button>
            </div>
          </div>`).join('')}
      </div>
      <div class="form-group">
        <label>Justification (commune à ces lots) *</label>
        <textarea id="fix-lot-note" class="form-control" rows="2" required placeholder="Ex : comptage physique du 20/12, correction d'une donnée historique corrompue"></textarea>
      </div>
    `, { footer: `<button class="btn btn-secondary" onclick="UI.closeModal()">Fermer</button>` });
    if (window.lucide) lucide.createIcons();
  } catch (err) {
    UI.toast('Erreur : ' + (err.message || err), 'error');
  }
}
window.showFixInvalidLots = showFixInvalidLots;

async function submitFixInvalidLot(lotId, productId) {
  return StockLedger.once('fix-lot-' + lotId, async () => {
    try {
      if (DB.AppState.currentUser?.role !== 'admin' || !Auth.can('stock_adjust')) {
        UI.toast('⛔ Permission refusée.', 'error'); return;
      }
      const note = document.getElementById('fix-lot-note')?.value?.trim();
      if (!note) { UI.toast('La justification est obligatoire.', 'warning'); return; }
      const qtyInput = document.getElementById('fix-lot-qty-' + lotId);
      if (!qtyInput || qtyInput.value === '') { UI.toast('Indiquez la quantité réelle pour ce lot.', 'warning'); return; }

      const result = await StockLedger.fixInvalidLot(lotId, qtyInput.value, note);
      await DB.writeAudit('STOCK_FIX_INVALID_LOT', 'lots', lotId, {
        productId: result.productId, before: result.before, after: result.after, note,
        by: DB.AppState.currentUser.name || DB.AppState.currentUser.username
      });

      qtyInput.closest('.form-row')?.remove();
      UI.toast('Lot corrigé : ' + JSON.stringify(result.before) + ' → ' + result.after +
        ' (sur cette caisse — vérifiez ensuite « Corriger l\'écart » si le solde diffère des lots).', 'success', 8000);

      if (!document.querySelectorAll('#fix-lot-rows .form-row').length) {
        UI.closeModal();
        Router.navigate('stock');
      }
    } catch (err) {
      UI.toast('Erreur : ' + (err.message || err), 'error', 7000);
    }
  });
}
window.submitFixInvalidLot = submitFixInvalidLot;

// Les anciens raccourcis restent compatibles. Le diagnostic ne modifie aucun lot.
async function bulkRepairStockLots() {
  await window._softRefreshStock();
  const rows = (window._stockData || []).filter(p => p.stockMismatch);
  const select = document.getElementById('stock-filter-status');
  if (select) { select.value = 'mismatch'; filterStock(); }
  const missing = document.getElementById('stock-unlinked');
  const details = missing?.querySelector('details');
  if (details) details.open = true;
  UI.toast(rows.length + ' écart(s) sur fiche, ' + (missing?.dataset.count || 0) +
    ' référence(s) sans fiche. Aucune quantité modifiée.', 'info', 7000);
}
window.bulkRepairStockLots = bulkRepairStockLots;

window.filterStock = filterStock;
window.viewProductLots = viewProductLots;
window.showStockMovements = showStockMovements;
window.renderStockEntry = renderStockEntry;
window.submitStockEntry = submitStockEntry;
window.editProduct = editProduct;
window.showAdjustStock = showAdjustStock;
window.submitAdjustStock = submitAdjustStock;
window.importStockCsv = async function(event) {
  if (window.Auth && !Auth.can('stock_import') && DB.AppState.currentUser?.role !== 'admin') {
    UI.toast('⛔ Vous n\'avez pas la permission d\'importer des stocks.', 'error', 4000);
    return;
  }
  const file = event.target.files[0];
  if (!file) return;
  UI.closeModal();
  const reader = new FileReader();
  reader.onload = async (e) => {
    let importedCount = 0, lineNumber = 1;
    try {
      UI.toast('Importation et analyse en cours...', 'info');
      const text = e.target.result;
      // Support \r\n (Windows) et \n (Unix)
      const lines = text.split(/\r?\n/).filter(l => l.trim() !== '');
      if (lines.length < 2) throw new Error('Fichier CSV vide ou invalide');

      // Support virgule ET point-virgule comme séparateur
      const firstLine = lines[0];
      const delimiter = firstLine.includes(';') ? ';' : ',';
      const headers = StockLedger.csvRow(firstLine, delimiter).map(h => h.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
      const mapCol = (names) => {
        for (let n of names) {
          const idx = headers.findIndex(h => h.includes(n));
          if (idx !== -1) return idx;
        }
        return -1;
      };

      const cCode     = mapCol(['code']);
      const cName     = mapCol(['name', 'nom', 'produit']);
      const cDci      = mapCol(['dci', 'molecule']);
      const cBrand    = mapCol(['brand', 'marque', 'labo']);
      const cForm     = mapCol(['form', 'forme']);
      const cCat      = mapCol(['categorie', 'category', 'cat']);
      const cBuyPrice = mapCol(['prix achat', 'buyprice', 'achat']);
      const cSellPrice= mapCol(['prix vente', 'sellprice', 'vente']);
      const cRx       = mapCol(['rx']);
      const cLot      = mapCol(['lot', 'lotnumber']);
      const cExpiry   = mapCol(['peremption', 'expiry', 'expiration']);
      const cQty = headers.findIndex(h => ['quantite', 'qty', 'quantity', 'qte', 'quantite recue'].includes(h));
      const cLocation = mapCol(['location', 'emplacement', 'reserve']);
      const cInvoice  = mapCol(['invoice', 'facture']);
      const cSupplier = mapCol(['supplier', 'fournisseur']);

      if (cName === -1 || cQty === -1) {
        throw new Error('Les colonnes Nom et Quantité sont obligatoires.');
      }

      const productsAll = await DB.dbGetAll('products');
      const invoicesAll = await DB.dbGetAll('invoices');
      const suppliersAll = await DB.dbGetAll('suppliers');

      let newProductsCount = 0;
      for (let i = 1; i < lines.length; i++) {
        lineNumber = i + 1;
        const cols = StockLedger.csvRow(lines[i], delimiter);
        if (cols.length !== headers.length) throw new Error('Colonnes CSV incorrectes');
        const pName = cols[cName];
        if (!pName) throw new Error('Nom manquant');

        // Quantité : on accepte 0 pour créer le produit sans lot
        const qty = StockLedger.quantity(cols[cQty], true);

        const buyPrice  = cBuyPrice  !== -1 ? (parseFloat(cols[cBuyPrice])  || 0) : 0;
        const sellPrice = cSellPrice !== -1 ? (parseFloat(cols[cSellPrice]) || 0) : 0;
        const category  = cCat       !== -1 && cols[cCat]  ? cols[cCat]  : 'Médicament';
        const rxVal     = cRx        !== -1 && cols[cRx]   ? cols[cRx].toLowerCase() : 'non';
        const requiresRx = rxVal === 'oui' || rxVal === 'yes' || rxVal === 'true' || rxVal === '1';
        const lotNumber = cLot !== -1 && cols[cLot] ? cols[cLot] : '';
        // Conversion date : accepte YYYY-MM-DD ou nombre Excel (ex: 46023)
        let rawExpiry   = cExpiry !== -1 && cols[cExpiry] ? cols[cExpiry].trim() : '';
        let expiryStr = null;
        if (rawExpiry) {
          if (/^\d{5,6}$/.test(rawExpiry)) {
            // Numéro de série Excel → date ISO
            const excelNum = parseInt(rawExpiry, 10);
            const baseDate = new Date(1899, 11, 30);
            const d = new Date(baseDate.getTime() + excelNum * 86400000);
            const mm = String(d.getMonth() + 1).padStart(2, '0');
            const dd = String(d.getDate()).padStart(2, '0');
            expiryStr = `${d.getFullYear()}-${mm}-${dd}`;
          } else {
            expiryStr = rawExpiry;
          }
        }
        let location = cLocation !== -1 && cols[cLocation] ? cols[cLocation].toLowerCase() : 'reserve';
        if (location !== 'rayon' && location !== 'reserve') location = 'reserve';
        const invoiceNum   = cInvoice  !== -1 && cols[cInvoice]  ? cols[cInvoice]  : null;
        const supplierName = cSupplier !== -1 && cols[cSupplier] ? cols[cSupplier] : null;

        // 1. Trouver ou Créer le Produit
        const code = cCode < 0 ? '' : cols[cCode];
        const byName = productsAll.filter(p => StockLedger.key(p.name) === StockLedger.key(pName));
        const matches = code ? productsAll.filter(p => StockLedger.key(p.code) === StockLedger.key(code)) : byName;
        if (matches.length > 1 || (code && !matches.length && byName.length) ||
            (matches.length && !byName.includes(matches[0]))) throw new Error('Code ou nom ambigu pour ' + pName);
        const prod = matches[0];
        const pid = prod?.id ?? StockLedger.id();
        const newProd = prod ? null : { id: pid, code: code || 'AUTO-' + pid, name: pName,
          dci: cols[cDci] || '', brand: cols[cBrand] || '', form: cols[cForm] || '', category,
          salePrice: sellPrice, purchasePrice: buyPrice, requiresPrescription: requiresRx,
          minStock: _defaultMinStock(), status: 'active' };
        const invoices = invoiceNum && qty ? invoicesAll.filter(i => StockLedger.key(i.invoiceNumber) === StockLedger.key(invoiceNum)) : [];
        if (invoices.length > 1) throw new Error('Numéro de facture ambigu.');
        const details = invoiceNum && qty ? { id: StockLedger.id(), invoiceNumber: invoiceNum,
          supplierId: suppliersAll.find(s => StockLedger.key(s.name) === StockLedger.key(supplierName))?.id || null,
          supplierName: supplierName || 'Import CSV', date: StockLedger.today(), status: 'validated', createdAt: Date.now() } : null;
        const savedInvoice = await recordStockEntry({ productId: pid, quantity: qty,
          unitPrice: buyPrice || prod?.purchasePrice || 0, salePrice: sellPrice, lotNumber,
          expiryDate: expiryStr, location, note: 'Import CSV' }, newProd, invoices[0], details);
        if (newProd) { productsAll.push(newProd); newProductsCount++; }
        if (savedInvoice && !invoices.length) invoicesAll.push(savedInvoice);
        if (qty > 0) importedCount++;
      }

      UI.toast(`Import réussi : ${importedCount} lots avec stock, ${newProductsCount} produits créés/mis à jour`, 'success');
      if (event.target) event.target.value = '';
      if (typeof DB.syncToSupabase === 'function') DB.syncToSupabase();
      Router.navigate('stock');

    } catch (err) {
      UI.toast('Import arrêté à la ligne ' + lineNumber + ' — ' + err.message + '. Lots déjà enregistrés : ' + importedCount, 'error', 9000);
      if (event.target) event.target.value = '';
    }
  };
  reader.readAsText(file);
};

window.showImportStockModal = function() {
  const content = `
    <div class="info-box" style="margin-bottom:15px">
      <strong>Format accepté :</strong> Fichier CSV avec séparateur <b>virgule (,)</b> ou <b>point-virgule (;)</b>.<br>
      Les colonnes sont détectées automatiquement.<br><br>
      <b>Colonnes obligatoires :</b> <code>Nom</code>, <code>Quantite</code>.<br>
      <b>Colonnes optionnelles :</b> <code>Code</code>, <code>DCI</code>, <code>Marque</code>, <code>Categorie</code>, <code>Prix Vente</code>, <code>Prix Achat</code>, <code>Rx</code>, <code>Date de peremption</code>.<br><br>
      ✅ Les <b>dates de péremption Excel</b> (ex: 46023) sont converties automatiquement.<br>
      ✅ Les produits avec quantité = 0 sont <b>créés sans lot</b> (stock nul).
    </div>
    <div style="display:flex; gap:10px; justify-content:center;">
      <button class="btn btn-outline" onclick="downloadStockCsvTemplate()"><i data-lucide="download"></i> Télécharger le Modèle</button>
      <button class="btn btn-primary" onclick="document.getElementById('import-stock-file').click()"><i data-lucide="upload"></i> Choisir le Fichier CSV</button>
    </div>
  `;
  UI.modal('<i data-lucide="file-spreadsheet" class="modal-icon-inline"></i> Importation Avancée de Stock', content);
  if (window.lucide) lucide.createIcons();
};

window.downloadStockCsvTemplate = function() {
  const headers = "Nom;Quantité;Achat;Vente;Expiration;Lot;Emplacement;Facture;Fournisseur;DCI;Marque;Forme\\n";
  const blob = new Blob([headers], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'Modele_Import_Stock.csv';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
};

window.filterStockEntryProducts = function(query) {
  const resultsDiv = document.getElementById('stock-entry-product-results');
  if (!resultsDiv) return;
  
  // Update productId to empty if user is typing manually
  const selectedId = document.getElementById('stock-entry-product-id');
  if (selectedId.value) {
    for (const name of ['lotNumber', 'expiryDate', 'purchasePrice', 'salePrice', 'supplier']) {
      const input = document.querySelector('#stock-entry-form [name="' + name + '"]');
      if (input) input.value = '';
    }
  }
  selectedId.value = '';
  
  if (!query || query.length < 2) {
    resultsDiv.style.display = 'none';
    return;
  }
  const q = query.toLowerCase();
  const products = window._stockData || [];
  const matches = products.filter(p =>
    (p.name || '').toLowerCase().includes(q) ||
    (p.code || '').toLowerCase().includes(q) ||
    (p.dci || '').toLowerCase().includes(q)
  ).slice(0, 20);

  let html = '';
  
  if (matches.length > 0) {
    html += matches.map(p => `
      <div style="padding:8px 12px;cursor:pointer;border-bottom:1px solid var(--border);font-size:13px;display:flex;justify-content:space-between;align-items:center;"
           onmouseover="this.style.background='var(--surface-2)'" onmouseout="this.style.background=''"
           onclick="selectStockEntryProduct(${p.id}, '${(p.name || '').replace(/'/g, "\\'")}')">
        <div><strong>${p.name}</strong> <span class="text-muted">${p.dci || ''}</span></div>
        <code class="code-tag">${p.code}</code>
      </div>
    `).join('');
  }
  
  html += `
    <div style="padding:10px;cursor:pointer;background:rgba(46,134,193,0.1);color:#2E86C1;font-size:13px;text-align:center;border-top:1px solid var(--border);"
         onclick="selectStockEntryProduct('', '${query.replace(/'/g, "\\'")}')">
      <i data-lucide="plus-circle" style="width:14px;height:14px;vertical-align:middle;"></i> Ajouter comme nouveau médicament : <strong>${query}</strong>
      <div style="font-size:11px;opacity:0.8;margin-top:2px;">(Il est conseillé de créer depuis le catalogue)</div>
    </div>
  `;

  resultsDiv.innerHTML = html;
  if (window.lucide) lucide.createIcons();
  resultsDiv.style.display = 'block';
};

window.selectStockEntryProduct = async function(id, label) {
  document.getElementById('stock-entry-product-id').value = id || '';
  document.getElementById('stock-entry-product-search').value = label;
  document.getElementById('stock-entry-product-results').style.display = 'none';

  if (!id) return;
  const products = window._stockData || [];
  const prod = products.find(p => p.id == id);
  if (!prod) return;

  const getF = (name) => document.querySelector(`#stock-entry-form [name="${name}"]`);
  
  if (getF('purchasePrice') && !getF('purchasePrice').value) getF('purchasePrice').value = prod.purchasePrice || '';
  if (getF('salePrice') && !getF('salePrice').value) getF('salePrice').value = prod.salePrice || '';
  if (getF('supplier') && !getF('supplier').value && prod.supplierId) {
    try {
      const sups = await DB.dbGetAll('suppliers');
      const sup = sups.find(s => s.id === prod.supplierId);
      if (sup) getF('supplier').value = sup.name;
    } catch(e) {}
  }

};

window._softRefreshStock = async function() {
  if (window._bulkRepairInProgress) return;
  if (document.getElementById('stock-table-container')) {
    const {products, stock:stockAll, lots, settings} = await DB.readSnapshot(['products','stock','lots','settings']);
    if (!document.getElementById('stock-table-container')) return;
    stockDiagnostics(products, stockAll, lots);
    const stockData = buildStockRows(products, stockAll, lots, settings || []);
    window._stockData = stockData;
    
    // Update stats bar if it exists
    // Ciblage par identifiant : les index de position cassaient dès qu'un
    // compteur était ajouté ou masqué. Mêmes définitions qu'au premier rendu.
    const mismatch = stockData.filter(p => p.stockMismatch || p.noLot).length;
    const expired = stockData.filter(p => matchesExpiry(p, 'expired')).length;
    const setStat = (id, value) => {
      const el = document.getElementById(id);
      if (el) el.textContent = value;
    };
    setStat('stat-total', stockData.length);
    setStat('stat-instock', stockData.filter(p => p.currentStock > 0).length);
    setStat('stat-low', stockData.filter(p => p.currentStock > 0 && p.currentStock <= p.minStock).length);
    setStat('stat-ruptures', stockData.filter(p => p.confirmedZero).length);
    setStat('stat-expiry', stockData.filter(p => matchesExpiry(p, 'expiry')).length);
    setStat('stat-expired', expired);
    setStat('stat-mismatch', mismatch);
    setStat('stat-uninitialized', stockData.filter(p => p.uninitialized).length);
    const mismatchChip = document.getElementById('stock-mismatch');
    if (mismatchChip) mismatchChip.style.display = mismatch ? '' : 'none';
    const expiredChip = document.getElementById('stock-expired');
    if (expiredChip) expiredChip.style.display = expired ? '' : 'none';
    
    if (typeof filterStock === 'function') {
      filterStock();
    }
  }
};

window.exportStockPDF = function() {
  if (!window.PDFExport) return UI.toast("Module PDF non chargé", "error");
  const showBuyPrice = Auth.can('stock_view_purchase_price');
  
  const data = (window._stockData || []).map(p => {
    const row = [
      p.code,
      p.name,
      p.stockMismatch ? 'À vérifier' : String(p.currentStock ?? 'Non initialisé'),
      p.qtyRayon.toString(),
      p.qtyReserve.toString()
    ];
    if (showBuyPrice) {
      row.push(UI.formatCurrency(p.purchasePrice || p.prixAchat || 0));
    }
    return row;
  });
  
  const headers = ["Code", "Produit", "Stock Total", "Rayon", "Réserve"];
  if (showBuyPrice) {
    headers.push("Prix Achat");
  }
  
  window.PDFExport.generate("État du Stock Global", headers, data);
};

window.exportInventoryPDF = function() {
  if (window.Auth && !Auth.can('inventory_export') && DB.AppState.currentUser?.role !== 'admin') {
    UI.toast('⛔ Vous n\'avez pas la permission d\'exporter le procès-verbal d\'inventaire.', 'error', 4000);
    return;
  }
  if (!window.PDFExport) return UI.toast("Module PDF non chargé", "error");
  const data = (window._inventoryItems || []).map(item => [
    item.code,
    item.name,
    item.systemQty.toString(),
    (item.physicalQty !== undefined ? item.physicalQty : '').toString(),
    ((item.physicalQty || 0) - item.systemQty).toString()
  ]);
  const headers = ["Code", "Produit", "Stock Système", "Qté Physique", "Écart"];
  window.PDFExport.generate("Procès-Verbal d'Inventaire", headers, data, { orientation: 'l' });
};

Router.register('stock', renderStock);
