// OrdiveX — opérations locales de stock. Les lectures et écritures partagent
// une seule transaction IndexedDB. Aucun appel réseau dans cette transaction.
const StockLedger = (() => {
  const tracked = new Set(['products', 'stock', 'lots', 'movements']);
  const physical = lot => ['active', 'blocked', 'recalled'].includes(lot.status);
  const onShelf = lot => lot.status === 'active' && (!lot.location || lot.location === 'rayon');
  const today = () => new Date().toISOString().slice(0, 10);
  const key = value => String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  function quantity(value, allowZero = false) {
    const n = Number(value);
    if (!/^\d+$/.test(String(value).trim()) || !Number.isSafeInteger(n) || n > 2147483647 || n < (allowZero ? 0 : 1)) {
      throw new Error('Quantité entière ' + (allowZero ? 'positive ou nulle' : 'strictement positive') + ' requise.');
    }
    return n;
  }

  // 51 bits aléatoires, représentables sans perte en JS et dans les BIGINT
  // existants. Les clés déjà enregistrées ne sont jamais renumérotées.
  function id() {
    const words = crypto.getRandomValues(new Uint32Array(2));
    return 2 ** 51 + (words[0] & 0x7ffff) * 2 ** 32 + words[1];
  }
  function version(row) {
    return Number(row?._updatedAt ?? row?.updatedAt ?? 0) || 0;
  }
  function stamp(row, previous) {
    const result = { ...row, _updatedAt: Math.max(Date.now(), version(previous) + 1), _synced: false };
    if (!previous) result._createdAt = Date.now();
    if (previous && Object.hasOwn(previous, '_serverVersion')) result._serverVersion = previous._serverVersion;
    else if (previous?._synced === true) result._serverVersion = previous.updatedAt ?? previous._updatedAt ?? null;
    else if (previous?._synced === false && previous.updatedAt == null) delete result.updatedAt;
    return result;
  }
  const conflict = () => new Error('Données modifiées depuis la lecture. Rechargez et vérifiez les quantités.');
  const busy = new Set();
  async function once(action, execute) {
    if (busy.has(action)) return;
    busy.add(action);
    try { return await execute(); } finally { busy.delete(action); }
  }

  // "records" liste les documents liés à relire sous verrou (facture, vente...).
  // Le constructeur synchrone peut calculer plusieurs mouvements du même produit.
  async function commit(productIds, build, { records = [], stores = [], review = null } = {}) {
    if (_restoreInProgress) throw new Error('Restauration en cours. Attendez sa fin avant de saisir du stock.');
    const ids = [...new Set(productIds)];
    if (ids.some(v => !Number.isSafeInteger(v) || v <= 0)) throw new Error('Identifiant médicament invalide.');
    const database = db || await DB.initDB();
    const names = [...new Set(['syncQueue', 'settings', ...tracked, ...stores, ...records.map(r => r[0])])];
    const operationId = Array.from(crypto.getRandomValues(new Uint8Array(16)),
      byte => byte.toString(16).padStart(2, '0')).join('');
    return new Promise((resolve, reject) => {
      const tx = database.transaction(names, 'readwrite', { durability: 'strict' });
      const changed = new Set();
      const changes = new Map();
      const absolute = new Set();
      let sequence, project;
      const documents = new Map();
      const products = new Map(), stocks = new Map(), lots = new Map();
      const initial = new Map();
      const errors = [];
      let pending = 0, result;
      const store = name => tx.objectStore(name);
      function abort(error) {
        errors.push(error);
        try { tx.abort(); } catch (_) { /* déjà annulée */ }
      }
      tx.onabort = () => {
        const error = errors[0] || tx.error || new Error('Transaction de stock interrompue.');
        if (tx.error) _reportIDBError('stock', 'transaction', error);
        reject(error);
      };
      tx.oncomplete = () => {
        for (const name of changed) {
          _invalidateCache(name);
          _notifyUIChange(name);
        }
        resolve(result);
        if (changed.size) {
          if (window.NM?.notifyMutation) window.NM.notifyMutation('stock');
          else if (navigator.onLine) _scheduleSyncToSupabase();
        }
      };
      function read(request, save) {
        pending++;
        request.onsuccess = () => {
          try {
            save(request.result);
            if (--pending === 0) finish();
          } catch (error) { abort(error); }
        };
      }
      function write(name, type, row, previous) {
        // Le rôle gestionnaire de stock peut réceptionner sans créer de commande.
        const reception = name === 'purchaseOrders' && type === 'put' && previous &&
          ['partial', 'received'].includes(row.status) && Auth.can('po_receive');
        if (!reception) _checkWritePermission(name, type, true);
        const value = stamp(row, previous);
        value._stockOp = operationId;
        const key = name + ':' + value.id;
        const base = previous ? {
          // NULL est une version serveur connue sur les anciens catalogues.
          // Après une opération en attente, la base reste sa révision locale.
          version: previous._stockOp ? version(previous) :
            previous._serverVersion !== undefined ? previous._serverVersion : previous.updatedAt ?? version(previous),
          quantity: previous.quantity, lastMovementId: previous.lastMovementId ?? null,
          status: previous.status, location: previous.location, expiryDate: previous.expiryDate,
          productId: previous.productId
        } : null;
        const snapshot = Object.fromEntries(Object.entries(value).filter(([k]) => !k.startsWith('_')));
        snapshot.updatedAt = value._updatedAt;
        if (typeof snapshot.sessionId === 'string' && /^session_\d+$/.test(snapshot.sessionId)) {
          snapshot.sessionId = Number(snapshot.sessionId.slice(8));
        }
        changes.set(key, { table: name, row: snapshot, base: changes.has(key) ? changes.get(key).base : base });
        store(name)[type](value);
        changed.add(name);
        documents.set(name + ':' + value.id, value);
        return value;
      }
      function add(name, data) {
        const row = { ...data, id: data.id ?? id() };
        if (name === 'products' && (!products.has(row.id) || stocks.get(row.id) || lots.get(row.id)?.length)) {
          throw new Error('Identifiant non vérifié ou déjà associé à du stock. Vérifiez les écarts avant la création.');
        }
        const value = write(name, 'add', row);
        if (name === 'products') products.set(value.id, value);
        return value;
      }
      function get(name, recordId) {
        const row = documents.get(name + ':' + recordId);
        if (!row) throw new Error('Document introuvable. Rechargez la page.');
        return row;
      }
      function put(name, data) {
        const previous = name === 'products' ? product(data.id) : get(name, data.id);
        if (version(previous) !== version(data)) throw conflict();
        const value = write(name, 'put', data, previous);
        if (name === 'products') products.set(data.id, value);
        return value;
      }
      function product(pid) {
        const p = products.get(pid);
        if (!p) throw new Error('Médicament introuvable. Rechargez le catalogue.');
        return p;
      }
      function balance(pid) {
        product(pid);
        const row = stocks.get(pid);
        if (!row && lots.get(pid).some(l => physical(l) && l.quantity > 0)) {
          throw new Error('Stock absent avec des lots existants. Vérification nécessaire.');
        }
        return row ? quantity(row.quantity, true) : 0;
      }
      function movement(pid, delta, info) {
        const before = balance(pid);
        const after = quantity(before + delta, true);
        const old = stocks.get(pid);
        const movementId = id();
        if (delta || !old) {
          // Une même fiche reçoit la même clé de stock sur deux postes neufs.
          const row = old || { id: stockKey(pid), productId: pid, reservedQuantity: 0 };
          stocks.set(pid, write('stock', old ? 'put' : 'add',
            { ...row, quantity: after, lastMovementId: movementId, lastUpdated: Date.now() }, old));
        }
        const revision = stocks.get(pid)._updatedAt;
        add('movements', {
          type: delta < 0 ? 'EXIT' : 'ENTRY', userId: DB.AppState.currentUser?.id, ...info,
          id: movementId, productId: pid, quantity: delta, stockBefore: before, stockAfter: after,
          previousMovementId: old?.lastMovementId ?? null, date: new Date(revision).toISOString(),
          note: [info.note, 'Stock ' + before + ' → ' + after].filter(Boolean).join(' · ')
        });
      }
      function saveLot(lot, patch) {
        const next = write('lots', 'put', { ...lot, ...patch }, lot);
        Object.assign(lot, next);
      }
      function regularizeOrphan(pid, count, data) {
        if (lots.get(pid).length || balance(pid) !== count || count !== originalBalances.get(pid)) {
          throw new Error('Régularisation manuelle requise pour ce stock partiellement rattaché.');
        }
        // Rattachement du solde historique avant sa destruction explicite.
        initial.set(pid, count);
        return newLot(pid, count, data);
      }
      // Complète les lots pour qu'ils justifient exactement le solde déjà
      // enregistré, SANS toucher à ce solde. Contrepartie de reconcile() :
      // reconcile aligne le solde sur les lots et fait donc disparaître les
      // unités que les lots ne couvrent pas ; completeLots conserve les unités
      // comptées et crée le lot qui leur manquait. C'est ce que choisit le
      // traitement global quand la pharmacie refuse de perdre son inventaire.
      // Même mécanique que regularizeOrphan : initial.set() déclare le total
      // des lots d'avant comme valant déjà le solde, afin que finish()
      // constate une variation nulle des deux côtés.
      function completeLots(pid, count, details) {
        if (!review || !Auth.can('stock_adjust') || DB.AppState.currentUser?.role !== 'admin' ||
            !details?.note?.trim()) throw conflict();
        const list = lots.get(pid);
        const before = originalBalances.get(pid);
        const lotSum = initial.get(pid);
        const n = quantity(count);
        if (!list.length || !stocks.get(pid) || balance(pid) !== before ||
            lotSum + n !== before || list.some(l => !physical(l) && l.quantity !== 0)) throw conflict();
        initial.set(pid, before);
        return newLot(pid, n, {
          lotNumber: 'REGUL-' + today(), expiryDate: null, location: 'rayon', ...(details.lot || {})
        });
      }
      function newLot(pid, count, data) {
        const lot = add('lots', {
          lotNumber: '', status: 'active', location: 'rayon', receiptDate: today(),
          ...data, productId: pid, quantity: count, initialQuantity: count
        });
        lots.get(pid).push(lot);
        return lot;
      }
      function receive(pid, count, data, info) {
        const n = quantity(count, info.subType === 'INITIAL_STOCK');
        movement(pid, n, { ...info, lotNumber: data.lotNumber || '' });
        if (n) return newLot(pid, n, data);
      }
      function withdraw(pid, count, eligible, info) {
        const n = quantity(count);
        if (balance(pid) < n) throw new Error('Stock insuffisant pour ' + product(pid).name);
        const allocations = [];
        let left = n;
        for (const lot of eligible) {
          if (left === 0) break;
          if (lot.productId !== pid || !lots.get(pid).includes(lot)) throw conflict();
          const take = Math.min(quantity(lot.quantity, true), left);
          if (!take) continue;
          saveLot(lot, { quantity: lot.quantity - take });
          allocations.push({ lotId: lot.id, quantity: take, lotNumber: lot.lotNumber || '' });
          left -= take;
        }
        if (left && lots.get(pid).length) throw new Error('Lots insuffisants ou indisponibles pour ' + product(pid).name);
        movement(pid, -n, { lotNumber: allocations[0]?.lotNumber, ...info });
        return allocations;
      }
      // Une régularisation ne reçoit aucun médicament. On ne change ni
      // les quantités, ni le statut, ni l'emplacement des lots existants.
      function reconcile(pid, target, details) {
        if (!review || !Auth.can('stock_adjust') || DB.AppState.currentUser?.role !== 'admin' ||
            !stocks.has(pid) || !stocks.get(pid) || !details?.note?.trim()) throw conflict();
        const before = balance(pid);
        const list = lots.get(pid);
        const total = initial.get(pid);
        if (!list.length || target !== total || target === before ||
            target < (stocks.get(pid).reservedQuantity || 0) ||
            list.some(l=>!physical(l) && l.quantity!==0)) throw conflict();
        absolute.add(pid);
        initial.set(pid,before);
        movement(pid,target-before,{ type:'ADJUSTMENT',subType:'STOCK_RECONCILIATION',
          reference:operationId, note:details.note });
      }
      // Attribue une fiche produit à un ancien solde/lot orphelin (stock ou
      // lots sans aucune fiche correspondante). Ne touche ni le solde ni les
      // lots existants — crée uniquement la fiche manquante, sur l'identifiant
      // déjà porté par ces lignes. add('products', ...) refuse volontairement
      // ce cas précis (identifiant déjà associé à du stock) : c'est cette
      // fonction, réservée et tracée, qui doit être utilisée à la place.
      function claimOrphan(pid, name, count, details) {
        if (!review || !Auth.can('stock_adjust') || DB.AppState.currentUser?.role !== 'admin' ||
            products.get(pid) || !String(name || '').trim() || !details?.note?.trim()) throw conflict();
        const stock = stocks.get(pid);
        const list = lots.get(pid);
        if (!stock && !list.length) throw conflict();
        if ((stock?.quantity ?? null) !== count) throw conflict();
        const row = write('products', 'add', {
          id: pid, name: String(name).trim(), status: 'active', requiresPrescription: false,
          minStock: 10, salePrice: 0, purchasePrice: 0, unit: 'boîte',
        });
        products.set(pid, row);
        return row;
      }
      function adjust(pid, expected, target, info) {
        absolute.add(pid);
        if (balance(pid) !== expected) throw conflict();
        if (lots.get(pid).length && initial.get(pid) !== expected) {
          throw new Error('Écart entre stock et lots. Vérifiez les lots avant tout ajustement.');
        }
        const delta = quantity(target, true) - expected;
        if (delta > 0) receive(pid, delta, { lotNumber: 'AJ-' + id(), expiryDate: null }, info);
        if (delta < 0) withdraw(pid, -delta, lots.get(pid).filter(l => l.status === 'active')
          .sort((a, b) => Number(onShelf(b)) - Number(onShelf(a))), info);
      }
      function finish() {
        for (const pid of ids) {
          const row = stocks.get(pid);
          const list = lots.get(pid);
          if (row?._stockConflict || products.get(pid)?._stockConflict || list.some(l => l._stockConflict)) {
            throw new Error('Conflit de synchronisation. Vérifiez le stock sur les autres postes avant de poursuivre.');
          }
          initial.set(pid, list.filter(physical).reduce((s, l) => s + quantity(l.quantity, true), 0));
        }
        if (review) review.verify({products,stocks,lots,project});
        result = build({ get, add, put, product, balance, receive, withdraw, adjust, reconcile, claimOrphan, movement,
          lots: pid => lots.get(pid), saveLot, newLot, regularizeOrphan, completeLots });
        if (result?.then) throw new Error('Une opération de stock doit être synchrone.');
        for (const pid of ids) {
          const list = lots.get(pid);
          if (!list.length) continue;
          const total = list.filter(physical).reduce((s, l) => s + quantity(l.quantity, true), 0);
          const oldTotal = initial.get(pid);
          const before = originalBalances.get(pid);
          if (total - oldTotal !== (stocks.get(pid)?.quantity || 0) - before) throw conflict();
          // Une opération ordinaire sur un ancien écart serait refusée
          // au serveur et bloquerait toutes les opérations suivantes.
          if (total !== (stocks.get(pid)?.quantity ?? 0) &&
              (changes.has('stock:'+stocks.get(pid)?.id) || list.some(l=>changes.has('lots:'+l.id)))) {
            throw new Error('Solde et lots différents. Ouvrez Corriger les écarts avant de modifier ce produit.');
          }
        }
        if (changes.size) {
          store('syncQueue').add({
            id: 'stock:' + String(sequence).padStart(16, '0'), status: 'stock_pending',
            type: 'stock', project, createdAt: Date.now(),
            operation: { id: operationId, absolute: [...absolute], changes: [...changes.values()] }
          });
          changed.add('syncQueue');
        }
      }
      const originalBalances = new Map();
      try {
        // Le verrou de la file impose le même ordre entre onglets, même si l'horloge recule.
        read(store('settings').get('supabase_url'), settings => {
          project = String(settings?.value || '').trim().replace(/\/+$/, '');
        });
        if (review) {
          read(store('syncQueue').getAll(), rows=>review.checkQueue(rows));
          read(store('settings').getAll(), rows=>review.checkScope(rows));
          for (const pid of ids) read(store('movements').index('productId').getAll(pid),
            rows=>review.checkHistory(pid,rows));
        }
        read(store('syncQueue').index('status').openKeyCursor('stock_pending', 'prev'), cursor => {
          sequence = Math.max(Date.now(), cursor ? Number(cursor.primaryKey.slice(6)) + 1 : 1);
          if (!Number.isSafeInteger(sequence)) throw new Error('File de stock illisible.');
        });
        for (const pid of ids) {
          read(store('products').get(pid), p => products.set(pid, p));
          read(store('stock').index('productId').get(pid), s => {
            stocks.set(pid, s);
            originalBalances.set(pid, s?.quantity || 0);
          });
          read(store('lots').index('productId').getAll(pid), list => lots.set(pid, list));
        }
        for (const [name, recordId] of records) {
          read(store(name).get(recordId), row => documents.set(name + ':' + recordId, row));
        }
        if (pending === 0) finish();
      } catch (error) { abort(error); }
    });
  }
  function stockKey(pid) {
    const result = 2 ** 52 + pid;
    if (!Number.isSafeInteger(result)) throw new Error('Identifiant produit hors limites.');
    return result;
  }

  // Une péremption est une date civile. Éviter tout décalage de fuseau pour
  // les anciens horodatages ISO et contrôler les dates des CSV fournisseurs.
  function expiryDay(value) {
    const raw = String(value ?? '').trim();
    const iso = /^(\d{4}-\d{2}-\d{2})(?:[T ]\d{2}:\d{2}.*)?$/.exec(raw);
    const fr = /^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/.exec(raw);
    const day = iso?.[1] || (fr && [fr[3], fr[2].padStart(2, '0'), fr[1].padStart(2, '0')].join('-'));
    if (!day || day.startsWith('0000-')) return '';
    const parsed = new Date(day);
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day ? day : '';
  }

  function sellable(lot) {
    if (!onShelf(lot) || !Number.isSafeInteger(lot.quantity) || lot.quantity<=0) return false;
    if (!lot.expiryDate) return true;
    const day = expiryDay(lot.expiryDate);
    const now = new Date();
    return !!day && day > new Date(now.getTime()-now.getTimezoneOffset()*60000).toISOString().slice(0,10);
  }
  function nextExpiry(lots) {
    let next = null;
    for (const lot of lots) {
      if (lot.status !== 'active' || !(lot.quantity > 0)) continue;
      const date = expiryDay(lot.expiryDate);
      if (date && (!next || date < next.date || (date === next.date && lot.id < next.lot.id))) next = { date, lot };
    }
    return next;
  }

  // Diagnostic en lecture seule. Un lot et un solde décrivent les mêmes unités.
  function unlinked(products, stocks, lots) {
    const known = new Set(products.map(p => p.id));
    const groups = new Map();
    function group(pid) {
      if (!groups.has(pid)) groups.set(pid, {productId:pid, balances:0, units:0, lots:0, lotUnits:0, invalid:false});
      return groups.get(pid);
    }
    function add(row, key, value) {
      if (Number.isSafeInteger(value) && value >= 0) row[key] += value;
      else row.invalid = true;
    }
    for (const stock of stocks) {
      if (known.has(stock.productId)) continue;
      const row = group(stock.productId);
      row.balances++;
      add(row, 'units', stock.quantity);
    }
    for (const lot of lots) {
      if (known.has(lot.productId)) continue;
      const row = group(lot.productId);
      row.lots++;
      if (physical(lot)) add(row, 'lotUnits', lot.quantity);
    }
    return [...groups.values()].sort((a,b) => b.units - a.units || b.lotUnits - a.lotUnits);
  }

  // Même lecture pour les filtres et compteurs du catalogue et du stock.
  // Une fiche vierge reste distincte d'un zéro confirmé et d'un total perdu.
  function stockIndex(stockRows, lots) {
    const stocks = new Map(stockRows.map(s => [s.productId, s]));
    const groups = new Map();
    for (const lot of lots) {
      if (!groups.has(lot.productId)) groups.set(lot.productId, []);
      groups.get(lot.productId).push(lot);
    }
    return product => {
      const stock = stocks.get(product.id);
      const history = groups.get(product.id) || [];
      const list = history.filter(physical);
      let qtyRayon = 0, qtyReserve = 0, blocked = 0, recalled = 0, available = 0;
      const invalid = history.some(l=>!Number.isSafeInteger(l.quantity) || l.quantity<0 || (!physical(l) && l.quantity>0));
      for (const lot of list) {
        if (!Number.isSafeInteger(lot.quantity) || lot.quantity<0) continue;
        if (lot.status === 'blocked') blocked += lot.quantity;
        else if (lot.status === 'recalled') recalled += lot.quantity;
        else if (lot.location === 'reserve') qtyReserve += lot.quantity;
        else {
          qtyRayon += lot.quantity;
          if (sellable(lot)) available += lot.quantity;
        }
      }
      const lotSum = qtyRayon + qtyReserve + blocked + recalled;
      const currentStock = stock?.quantity ?? null;
      const syncConflict = !!(product._stockConflict || stock?._stockConflict || history.some(l => l._stockConflict));
      const uninitialized = !stock && !history.length && !syncConflict;
      const stockMismatch = syncConflict || invalid || (!uninitialized && (!Number.isSafeInteger(currentStock) || currentStock < 0)) ||
        (history.length > 0 && currentStock !== lotSum);
      const matchesRupture = !stockMismatch && (currentStock === 0 || uninitialized);
      const isolated = !syncConflict && !invalid && blocked+recalled>0 && currentStock===qtyRayon+qtyReserve;
      const noLot = currentStock>0 && !list.length;
      return { confirmedZero: matchesRupture && !uninitialized, currentStock, qtyRayon, qtyReserve, blocked, recalled, available, isolated, noLot, invalid, lotSum, stockMismatch, syncConflict, uninitialized,
        matchesRupture, waiting: stock?._stockConflict === 'waiting', reservedQty: stock?.reservedQuantity || 0,
        lots: list, nextLotExpiry: nextExpiry(list)?.date || '' };
    };
  }

  function csvRow(line, delimiter) {
    const cells = [];
    let quoted = false, current = '';
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (quoted && line[i + 1] === '"') { current += '"'; i++; }
        else quoted = !quoted;
      } else if (!quoted && ch === delimiter) {
        cells.push(current.trim());
        current = '';
      } else current += ch;
    }
    if (quoted) throw new Error('Champ CSV incomplet.');
    cells.push(current.trim());
    return cells;
  }

  function purchase(ctx, item, invoice, extra = {}) {
    const pid = item.productId;
    const p = ctx.product(pid);
    if (p.status === 'inactive') throw new Error('Médicament inactif — ' + p.name);
    const price = item.unitPrice || p.purchasePrice;
    const sale = item.salePrice || p.salePrice;
    if ((price !== p.purchasePrice || sale !== p.salePrice) && Auth.can('products_edit')) {
      ctx.put('products', { ...p, purchasePrice: price, salePrice: sale });
    }
    return ctx.receive(pid, item.quantity, {
      lotNumber: item.lotNumber || '', expiryDate: item.expiryDate || null,
      purchasePrice: price, salePrice: sale, location: item.location || 'rayon',
      manufactureDate: item.manufactureDate || null,
      supplierId: invoice?.supplierId ?? item.supplierId ?? null,
      invoiceId: invoice?.id ?? null, invoiceRef: invoice?.invoiceNumber || null
    }, { subType: 'PURCHASE', reference: invoice?.invoiceNumber || item.lotNumber,
      invoiceRef: invoice?.invoiceNumber || null, ...extra });
  }

  function transfer(original, count) {
    return commit([original.productId], ctx => {
      const lot = ctx.lots(original.productId).find(l => l.id === original.id);
      const n = quantity(count);
      if (!lot || version(lot) !== version(original) || lot.location !== 'reserve' ||
          lot.status !== 'active' || n > lot.quantity) throw conflict();
      if (n === lot.quantity) ctx.saveLot(lot, { location: 'rayon' });
      else {
        const copy = Object.fromEntries(Object.entries(lot).filter(([k]) =>
          !k.startsWith('_') && !['id', 'updatedAt', 'createdAt'].includes(k)));
        ctx.saveLot(lot, { quantity: lot.quantity - n });
        ctx.newLot(lot.productId, n, { ...copy, location: 'rayon' });
      }
      ctx.add('movements', { productId: lot.productId, type: 'TRANSFER', quantity: 0,
        date: new Date().toISOString(), reference: lot.lotNumber, userId: DB.AppState.currentUser?.id,
        note: 'Transfert de ' + n + ' unités de la réserve vers le rayon' });
    });
  }

  function unitFactor(product, mode) {
    if (!product.allowUnitSale || !['box', 'subunit'].includes(mode)) return 1;
    return quantity(product.unitsPerBox || 1) * (mode === 'box' ? quantity(product.subUnitsPerBox || 1) : 1);
  }

  function restock(ctx, item, count, offset, info) {
    const pid = item.productId;
    const factor = item.stockUnitFactor || unitFactor(ctx.product(pid), item.saleMode);
    const amount = quantity(count) * factor;
    let skip = offset * factor, left = amount;
    const list = ctx.lots(pid);
    const allocations = item.lotAllocations ?? (!list.length && !item.lotId && !item.lotNumber ? [] :
      [{ lotId: item.lotId, lotNumber: item.lotNumber, quantity: item.quantity * factor }]);
    for (const allocation of allocations) {
      if (skip >= allocation.quantity) { skip -= allocation.quantity; continue; }
      const n = Math.min(left, allocation.quantity - skip);
      const matches = list.filter(l => allocation.lotId ? l.id === allocation.lotId :
        allocation.lotNumber && l.lotNumber === allocation.lotNumber);
      if (matches.length !== 1 || !physical(matches[0])) throw new Error('Lot à vérifier pour le retour de ' + ctx.product(pid).name);
      const lot = matches[0];
      ctx.saveLot(lot, { quantity: lot.quantity + n });
      left -= n;
      skip = 0;
      if (!left) break;
    }
    if (left && list.length) throw conflict();
    ctx.movement(pid, amount, { ...info, lotNumber: item.lotNumber });
  }

  // Un lot dont la quantité est NaN/négative empêche commit() de démarrer sur
  // ce produit : finish() calcule la somme des lots physiques AVANT même
  // d'appeler build(), et quantity() refuse toute valeur non entière ou
  // négative — aucune réparation normale (reconcile, adjust...) n'est donc
  // possible tant que ce lot précis n'est pas corrigé. Transaction dédiée et
  // minimale, hors du pipeline commit/build : elle ne touche que CE lot, après
  // re-vérification qu'il est toujours invalide au moment de l'écriture.
  async function fixInvalidLot(lotId, newQuantity, note) {
    if (!Auth.can('stock_adjust') || DB.AppState.currentUser?.role !== 'admin' || !String(note || '').trim()) {
      throw new Error('Droit d\'ajustement de stock (administrateur) et justification requis.');
    }
    const n = quantity(newQuantity, true);
    const database = db || await DB.initDB();
    return new Promise((resolve, reject) => {
      const tx = database.transaction(['lots'], 'readwrite', { durability: 'strict' });
      let result = null;
      tx.oncomplete = () => result ? resolve(result) : reject(new Error('Lot déjà corrigé ou introuvable. Rechargez la page.'));
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Correction annulée.'));
      const req = tx.objectStore('lots').get(lotId);
      req.onsuccess = () => {
        const lot = req.result;
        const wasInvalid = lot && (!Number.isSafeInteger(lot.quantity) || lot.quantity < 0 ||
          (!physical(lot) && lot.quantity > 0));
        if (!wasInvalid) { tx.abort(); return; }
        const before = lot.quantity;
        tx.objectStore('lots').put({
          ...lot, quantity: n, _updatedAt: Math.max(Date.now(), version(lot) + 1), _synced: false,
        });
        result = { productId: lot.productId, before, after: n };
      };
    });
  }

  return { commit, id, quantity, key, version, once, onShelf, physical, today, conflict,
    csvRow, expiryDay, sellable, nextExpiry, stockIndex, unlinked, purchase, transfer, unitFactor, restock, fixInvalidLot };
})();
window.StockLedger = StockLedger;
