// Synchronisation optimiste compatible avec les colonnes BIGINT "updatedAt".
// Ne jamais rejouer un instantané en guise d'accusé de réception.
const StockSync = (() => {
  const protectedStores = new Set(['stock', 'products', 'lots', 'movements']);
  const protects = name => protectedStores.has(name);
  const validId = id => Number.isSafeInteger(id) && id > 0;
  const sameIdentity = (name, a, b) => name === 'products'
    ? !a.code || !b.code || a.code === b.code
    : a.productId === b.productId;
  let lastWarning = 0;
  function warn(name, id) {
    console.warn('[Stock] Conflit de synchronisation', name, id);
    if (Date.now() - lastWarning > 30000 && window.UI) {
      lastWarning = Date.now();
      UI.toast('Conflit de stock. Données locales conservées. Vérifiez les écarts dans Gestion des Stocks.', 'warning', 9000);
    }
  }

  // Remonter la chaîne jusqu'au solde connu. Une simple mention du solde final
  // ne suffit pas à expliquer la diminution. Les anciennes lignes sans lien
  // ne peuvent justifier qu'une seule opération arithmétiquement exacte.
  function verifyDecrease(movements, local, target, done) {
    const seen = new Set();
    function inspect(movement, after, first) {
      if (!movement?._synced || movement._stockConflict || movement.productId !== target.productId ||
          !Number.isSafeInteger(movement.quantity) || !movement.quantity || seen.has(movement.id) ||
          (first && Date.parse(movement.date) !== target._updatedAt)) return done(false);
      seen.add(movement.id);
      const before = after - movement.quantity;
      if (!Number.isSafeInteger(before) || before < 0 ||
          (movement.stockBefore != null && movement.stockBefore !== before) ||
          (movement.stockAfter != null ? movement.stockAfter !== after :
           !String(movement.note || '').endsWith('Stock ' + before + ' → ' + after))) return done(false);
      const prev = movement.previousMovementId;
      if (prev == null || prev === local.lastMovementId) {
        return done(before === local.quantity && (prev != null || !local.lastMovementId || movement.stockBefore == null));
      }
      if (!validId(prev)) return done(false);
      const read = movements.get(prev);
      read.onsuccess = () => inspect(read.result, before, false);
    }
    if (target.lastMovementId != null) {
      const read = movements.get(target.lastMovementId);
      read.onsuccess = () => inspect(read.result, target.quantity, true);
    } else {
      const read = movements.index('date').getAll(new Date(target._updatedAt).toISOString());
      read.onsuccess = () => {
        const matches = read.result.filter(m => m.productId === target.productId);
        if (matches.length !== 1) return done(false);
        inspect(matches[0], target.quantity, true);
      };
    }
  }

  // La lecture de la version et son remplacement sont indissociables.
  function merge(name, rows, mode = 'pull') {
    if (!rows.length) return Promise.resolve(0);
    return new Promise((resolve, reject) => {
      const paired = mode === 'pull' && (name === 'movements' || name === 'stock');
      const tx = db.transaction(paired ? ['stock', 'movements'] : name, 'readwrite', { durability: 'strict' });
      const store = tx.objectStore(name);
      const key = name === 'settings' ? 'key' : 'id';
      let count = 0, stockChanged = false;
      tx.oncomplete = () => {
        if (count) _invalidateCache(name);
        if (stockChanged) {
          _invalidateCache('stock');
          _notifyUIChange('stock');
        }
        resolve(count);
      };
      function releaseDecrease(movement) {
        const stocks = tx.objectStore('stock');
        const read = stocks.index('productId').get(movement.productId);
        read.onsuccess = () => {
          const local = read.result;
          if (local?._stockConflict !== 'waiting' || !local._pendingDecrease) return;
          verifyDecrease(store, local, local._pendingDecrease, ok => {
            if (!ok) return;
            stocks.put(local._pendingDecrease);
            stockChanged = true;
          });
        };
      }
      function checkDecrease(local, value) {
        verifyDecrease(tx.objectStore('movements'), local, value, ok => {
          save(ok ? value : { ...local, _stockConflict: 'waiting', _pendingDecrease: value });
        });
      }
      tx.onabort = () => reject(tx.error || new Error('Fusion de stock interrompue.'));
      function save(value) {
        const req = store.put(value);
        req.onsuccess = () => {
          count++;
          if (name === 'movements' && paired && value.quantity) releaseDecrease(value);
        };
        req.onerror = event => {
          if (req.error?.name !== 'ConstraintError') return;
          event.preventDefault();
          event.stopPropagation();
          warn(name, value[key]);
          if (name === 'stock') {
            const existing = store.index('productId').get(value.productId);
            existing.onsuccess = () => { if (existing.result) flag(existing.result); };
          }
        };
      }
      function flag(row) {
        warn(name, row.id);
        if (row._stockConflict !== true) save({ ...row, _stockConflict: true });
      }
      // Deux valeurs concurrentes dans le même lot ne doivent pas écraser
      // le signalement du conflit lors des callbacks IndexedDB.
      const duplicates = new Set(), owners = new Map();
      if (name === 'stock' && paired) {
        for (const row of rows) {
          if (owners.has(row.productId) && owners.get(row.productId) !== row.id) duplicates.add(row.productId);
          owners.set(row.productId, row.id);
        }
      }
      for (const row of rows) {
        const id = row[key];
        if (id == null || _isPendingDelete(name, id)) continue;
        const read = store.get(id);
        read.onsuccess = () => {
          const local = read.result;
          if (mode === 'ack') {
            if (!local || local._synced !== false || local._stockConflict) return;
            const current = local._updatedAt === row._updatedAt;
            if (protects(name)) {
              if (!sameIdentity(name, local, row) && name !== 'products') return;
              if ((local._serverVersion ?? 0) > row._updatedAt) return;
              save({ ...local, _serverVersion: row._updatedAt, _synced: current });
            } else if (current) save({ ...local, _synced: true });
            if (current) _markAsSynced(name, id);
            return;
          }
          if (mode === 'conflict') {
            if (local) flag(local);
            return;
          }
          const waiting = name === 'stock' && local?._stockConflict === 'waiting';
          if (local?._synced === false || (local?._stockConflict && !waiting)) return;
          if (!validId(id) || (name !== 'products' && !validId(row.productId)) ||
              (['stock', 'lots'].includes(name) && (!Number.isSafeInteger(row.quantity) || row.quantity < 0))) {
            warn(name, id);
            return;
          }
          const incoming = Number(row.updatedAt || 0);
          if (!Number.isSafeInteger(incoming) || incoming < 0 || incoming > 8640000000000000) { warn(name, id); return; }
          if (waiting && incoming < local._pendingDecrease._updatedAt) return;
          if (local) {
            if (!sameIdentity(name, local, row)) { flag(local); return; }
            const known = Number(local._serverVersion ?? local.updatedAt ?? local._updatedAt ?? 0);
            if (incoming < known) return;
            if (incoming === known) {
              if (local.quantity !== row.quantity) flag(local);
              return;
            }
          }
          const value = { ...local, ...row, _synced: true, _updatedAt: incoming, _serverVersion: row.updatedAt ?? null };
          if (name !== 'stock') { save(value); return; }
          delete value._pendingDecrease;
          delete value._stockConflict;
          value.lastMovementId = row.lastMovementId ?? null;
          if (value.lastMovementId !== null && !validId(value.lastMovementId)) { if (local) flag(local); return; }
          const existing = store.index('productId').get(row.productId);
          existing.onsuccess = () => {
            if (duplicates.has(row.productId)) {
              if (existing.result) flag(existing.result);
              else if (owners.get(row.productId) === id) flag(value);
            } else if (existing.result && existing.result.id !== id) flag(existing.result);
            else if (local && value.quantity < local.quantity) checkDecrease(local, value);
            else save(value);
          };
        };
      }
    });
  }

  // Les insertions ne remplacent jamais une clé existante. Pour les mises
  // à jour, la comparaison est effectuée par le serveur dans le même UPDATE.
  async function send(sb, name, payloads, pending, heldProducts = new Set()) {
    const originals = new Map(pending.map(row => [row.id, row]));
    const accepted = [], conflicts = [];
    const creations = [], updates = [];
    for (const data of payloads) {
      const row = originals.get(data.id);
      if (!row || !validId(data.id) || !data.updatedAt || (name !== 'products' && !validId(data.productId))) {
        if (row) conflicts.push(row);
        continue;
      }
      if (Object.hasOwn(row, '_serverVersion') || row.updatedAt != null && row.updatedAt < row._updatedAt) updates.push(data);
      else creations.push(data);
    }
    // Un poste neuf peut ignorer une ligne de stock déjà présente sous un
    // ancien id auto-incrémenté. Ne jamais créer un second total pour ce produit.
    if (name === 'stock' && creations.length) {
      const owners = new Map();
      for (let i = 0; i < creations.length; i += 100) {
        const ids = creations.slice(i, i + 100).map(p => p.productId);
        const check = await _withTimeout(sb.from(name).select('id,productId').in('productId', ids));
        if (check.error) return { error: check.error };
        for (const existing of check.data || []) {
          owners.set(existing.productId, owners.has(existing.productId) ? null : existing.id);
        }
      }
      for (let i = creations.length - 1; i >= 0; i--) {
        const data = creations[i];
        if (owners.has(data.productId) && owners.get(data.productId) !== data.id) {
          conflicts.push(originals.get(data.id));
          creations.splice(i, 1);
        }
      }
    }
    let error;
    if (creations.length) {
      const reply = await _withTimeout(sb.from(name)
        .upsert(creations, { onConflict: 'id', ignoreDuplicates: true }).select('id'));
      error = reply.error;
      if (!error) {
        const inserted = new Set((reply.data || []).map(r => r.id));
        for (const data of creations) {
          if (inserted.has(data.id)) accepted.push(originals.get(data.id));
          else updates.push(data); // reprise après perte de l'accusé
        }
      }
    }
    async function update(data) {
      const row = originals.get(data.id);
      const known = Object.hasOwn(row, '_serverVersion') ? row._serverVersion : row.updatedAt;
      if (known !== undefined && Number(known) < data.updatedAt && name !== 'movements') {
        let query = sb.from(name).update(data).eq('id', data.id);
        if (name !== 'products') query = query.eq('productId', data.productId);
        query = known === null ? query.is('updatedAt', null) : query.eq('updatedAt', known);
        const result = await _withTimeout(query.select('id'));
        if (result.error) { error = result.error; return; }
        if (result.data?.length === 1) { accepted.push(row); return; }
      }
      const remote = await _withTimeout(sb.from(name).select('*').eq('id', data.id));
      if (remote.error) { error = remote.error; return; }
      const found = remote.data?.[0];
      if (found && Object.entries(data).every(([k, v]) => v === undefined || found[k] === v)) accepted.push(row);
      else conflicts.push(row);
    }
    for (let i = 0; i < updates.length && !error; i += 6) {
      await Promise.all(updates.slice(i, i + 6).map(update));
    }
    await merge(name, accepted, 'ack');
    if (conflicts.length) {
      for (const row of conflicts) heldProducts.add(name === 'products' ? row.id : row.productId);
      await merge(name, conflicts, 'conflict');
      _notifyUIChange(name);
    }
    return { error };
  }
  function pendingOperations() {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('syncQueue', 'readonly');
      const req = tx.objectStore('syncQueue').index('status').getAll('stock_pending', 100);
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error || new Error('File de stock indisponible.'));
    });
  }

  // Effacer l'opération et appliquer la réponse dans la même transaction.
  // Si une autre caisse ou un autre onglet a déjà confirmé, ne rien remplacer.
  function acknowledge(entry, receipt) {
    const { changes, id } = entry.operation;
    if (receipt?.id !== id || receipt.rows?.length !== changes.length) throw new Error('Réponse de stock incomplète.');
    changes.forEach(({ table, row }, i) => {
      const actual = receipt.rows[i];
      if (!actual || actual.id !== row.id || !validId(actual.updatedAt) ||
          (row.productId != null && actual.productId !== row.productId) ||
          (['stock', 'lots'].includes(table) && (!Number.isSafeInteger(actual.quantity) || actual.quantity < 0)) ||
          (table === 'movements' && actual.quantity !== row.quantity)) throw new Error('Réponse de stock incohérente.');
    });
    const names = [...new Set(changes.map(c => c.table))];
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['syncQueue', ...names], 'readwrite', { durability: 'strict' });
      const queue = tx.objectStore('syncQueue');
      tx.onabort = () => reject(tx.error || new Error('Confirmation locale interrompue.'));
      tx.oncomplete = () => {
        for (const name of names) { _invalidateCache(name); _notifyUIChange(name); }
        _invalidateCache('syncQueue');
        resolve();
      };
      const check = queue.get(entry.id);
      check.onsuccess = () => {
        if (check.result?.operation?.id !== id) return;
        changes.forEach(({ table, row }, i) => {
          const store = tx.objectStore(table);
          const read = store.get(row.id);
          read.onsuccess = () => {
            const local = read.result;
            if (!local || local._stockOp !== id) return;
            const actual = receipt.rows[i];
            const next = { ...local, _serverVersion: actual.updatedAt };
            delete next._stockOp;
            if (local._updatedAt === row.updatedAt) {
              Object.assign(next, actual, { _updatedAt: actual.updatedAt, _synced: true });
            }
            store.put(next);
          };
        });
        queue.delete(entry.id);
      };
    });
  }

  const productRetryDelay = 60000;
  function productRefusal(deferred) {
    const error = new Error('Document absent ou modifié (products)');
    error.code = 'STOCK_PRODUCT_CONFLICT';
    error.deferred = deferred;
    return error;
  }

  // Produits touchés par une opération. Le serveur vérifie la chaîne de
  // mouvements produit par produit : deux opérations qui visent le même
  // produit ne peuvent jamais être envoyées dans le désordre, alors que deux
  // opérations sur des produits distincts sont indépendantes.
  function entryProducts(entry) {
    const changes = Array.isArray(entry.operation?.changes) ? entry.operation.changes : [];
    const ids = new Set();
    for (const change of changes) {
      if (!change?.row || !protects(change.table)) continue;
      const id = change.table === 'products' ? change.row.id : change.row.productId;
      if (validId(id)) ids.add(id);
    }
    return ids;
  }

  // Coupure réseau ou serveur injoignable. Inutile d'insister sur les
  // opérations suivantes, et l'envoi des autres tables échouera aussi.
  function connectivityFailure(error) {
    if (error?.code === 'TIMEOUT') return true;
    return /timeout|failed to fetch|networkerror|network_offline|load failed/i
      .test(String(error?.message || ''));
  }

  // Panne globale : ne se corrige pas en passant à l'opération suivante (sur
  // une coupure, chaque tentative coûterait 30 s de plus). Arrête la file.
  // À l'inverse d'une coupure, une fonction absente ou un poste refusé
  // n'empêche pas les autres tables de partir : voir db.js.
  function globalFailure(error) {
    if (connectivityFailure(error) || error?.code === 'PGRST202') return true;
    return /poste non autoris|fonction serveur/i.test(String(error?.message || ''));
  }

  // Uniquement après un refus explicite. Comparer des versions techniques,
  // sans télécharger le catalogue ni remplacer la base du ticket refusé.
  async function inspectRefusal(sb, entry) {
    const at = Date.now();
    const changes = entry.operation.changes.filter(c => c.table === 'products' && c.base && validId(c.row.id));
    const sample = changes.slice(0, 100);
    if (!sample.length || !sb.from) return { at };
    const ids = sample.map(c => c.row.id);
    const reply = await _withTimeout(sb.from('products').select('id,updatedAt').in('id', ids), 5000);
    if (reply.error || !Array.isArray(reply.data)) return { at };
    const versions = new Map(reply.data.map(p => [p.id, p.updatedAt]));
    const result = { at, checked: sample.length, total: changes.length, unseen: 0, empty: 0, different: 0, ids: [] };
    for (const {row,base} of sample) {
      const value = versions.get(row.id);
      if (!versions.has(row.id)) result.unseen++;
      else if (value === base.version) continue;
      else if (value === null) result.empty++;
      else result.different++;
      if (result.ids.length < 5) result.ids.push(row.id);
    }
    return result;
  }

  // L'opération dont le serveur calcule l’empreinte doit rester rigoureusement identique.
  // Ne jamais réinsérer une entrée confirmée entre-temps par un autre onglet.
  function rememberRefusal(entry, info) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction('syncQueue', 'readwrite');
      const queue = tx.objectStore('syncQueue');
      tx.onabort = () => reject(tx.error);
      tx.oncomplete = () => { _invalidateCache('syncQueue'); resolve(); };
      const read = queue.get(entry.id);
      read.onsuccess = () => {
        const current = read.result;
        if (current?.status !== 'stock_pending' || current.project !== entry.project ||
            current.operation?.id !== entry.operation.id || current.productRefusal?.at > info.at) return;
        queue.put({ ...current, productRefusal: info });
      };
    });
  }

  async function flush(sb, isManual = false) {
    const entries = await pendingOperations();
    if (!entries.length) return 0;
    try {
      if (typeof sb.rpc !== 'function') throw new Error('Fonction serveur de stock indisponible.');
      const { settings } = await readSnapshot(['settings']);
      const project = String(settings.find(s => s.key === 'supabase_url')?.value || '').trim().replace(/\/+$/, '');
      // Vérifier la page entière avant le premier envoi. Une opération créée
      // sans projet ne peut pas hériter de la prochaine configuration du poste.
      if (!project || entries.some(entry => !entry.project || entry.project !== project)) {
        throw new Error('Projet de stock absent ou différent. Les opérations restent sur cette caisse.');
      }
      // Une opération en échec ne condamne plus la file entière. Avant, la
      // première erreur sortait de la boucle ET faisait avorter tout l'envoi
      // (y compris les ventes, patients et réglages, voir db.js) : une seule
      // fiche en conflit immobilisait indéfiniment le stock d'un poste, et la
      // donnée ne quittait jamais la caisse d'origine. Désormais seules les
      // opérations suivantes visant LES MÊMES produits sont reportées.
      const blocked = new Set();
      let pendingError = null;
      for (const entry of entries) {
        const touched = entryProducts(entry);
        if (blocked.size && [...touched].some(id => blocked.has(id))) continue;
        try {
          const age = Date.now() - entry.productRefusal?.at;
          if (!isManual && age >= 0 && age < productRetryDelay) throw productRefusal(true);
          const { data, error } = await _withTimeout(sb.rpc('ordivex_stock_apply', { p_op: entry.operation }), 30000);
          if (error?.message === 'Document absent ou modifié (products)') {
            const info = await inspectRefusal(sb, entry).catch(() => ({ at: Date.now() }));
            await rememberRefusal(entry, info).catch(() => console.warn('[Stock] Diagnostic non enregistré.'));
            throw productRefusal(false);
          }
          if (error) {
            const failure = new Error(error.message || 'Envoi de stock interrompu.');
            if (error.code) failure.code = error.code;
            throw failure;
          }
          await acknowledge(entry, data);
        } catch (error) {
          // Signaler en priorité une vraie erreur plutôt qu'une simple attente.
          if (!pendingError || (pendingError.deferred && !error.deferred)) pendingError = error;
          if (globalFailure(error)) {
            // Marque lue par db.js : seule une coupure doit faire avorter
            // l'envoi des autres tables.
            if (connectivityFailure(error)) error.stockOffline = true;
            throw error;
          }
          // Une opération sans produit identifiable (inventaire sans écart)
          // n'immobilise qu'elle-même : rien à inscrire dans la liste.
          for (const id of touched) blocked.add(id);
        }
      }
      if (pendingError) throw pendingError;
      return entries.length;
    } catch (error) {
      if (!error.deferred) {
        console.warn('[Stock] Opérations conservées en attente', error.message);
        const message = error.code === 'STOCK_PRODUCT_CONFLICT'
          ? 'Envoi suspendu. Vérifiez les fiches dans Paramètres → Cloud & Sync → Contrôler le stock de cette caisse. Ne ressaisissez pas les quantités.'
          : 'Stock en attente sur ce poste. Vérifiez la synchronisation avant de changer de caisse.';
        window.UI?.toast?.(message, 'warning', 9000);
      }
      throw error;
    }
  }

  // Utiliser uniquement les tables et les identifiants techniques. Les noms,
  // notes de vente et données du patient ne doivent pas sortir du registre.
  function describePending(entry, project) {
    const changes = Array.isArray(entry.operation?.changes) ? entry.operation.changes : [];
    const productIds = entryProducts(entry);
    const tables = new Set();
    for (const change of changes) {
      if (change?.row) tables.add(change.table);
    }
    const sale = changes.find(c => c?.table === 'sales');
    const label = tables.has('returns') ? 'Retour'
      : sale ? (sale.base === null ? 'Vente' : 'Modification de vente')
      : tables.has('invoices') ? 'Facture'
      : tables.has('purchaseOrders') ? 'Commande fournisseur'
      : tables.has('inventories') || tables.has('inventoryAdjustments') ? 'Inventaire'
      : tables.has('movements') ? 'Mouvement de stock'
      : tables.has('products') ? 'Fiche produit'
      : tables.has('lots') ? 'Modification de lot' : 'Opération à vérifier';
    const destination = !entry.project ? 'Sans projet associé'
      : entry.project === project ? 'Projet configuré' : 'Projet différent ou absent de cette caisse';
    const detail = {label, destination, products:productIds.size, createdAt:Number.isSafeInteger(entry.createdAt) ? entry.createdAt : null};
    const info = entry.productRefusal;
    if (info && validId(info.at)) {
      detail.refusal = { at:info.at };
      if (['checked','total','unseen','empty','different'].every(key => Number.isSafeInteger(info[key]) && info[key] >= 0)) {
        const {checked,total,unseen,empty,different} = info;
        const ids = Array.isArray(info.ids) ? info.ids.filter(id => validId(id) && productIds.has(id)).slice(0,5) : [];
        Object.assign(detail.refusal, {checked,total,unseen,empty,different,ids});
      }
    }
    return detail;
  }

  // Lecture légère destinée à l'indicateur permanent : ne lit QUE la file
  // d'envoi, là où inspectLocal relit tout le stock (produits, lots,
  // mouvements) et ne peut donc pas tourner à cadence régulière.
  // Sert à répondre à une seule question : « une écriture attend-elle depuis
  // trop longtemps, et sur quels produits ? »
  async function pendingAlert() {
    const { syncQueue } = await DB.readSnapshot(['syncQueue']);
    const pending = syncQueue.filter(entry => entry.status === 'stock_pending');
    if (!pending.length) return null;
    let oldest = null;
    const productIds = new Set();
    let refused = false;
    for (const entry of pending) {
      const at = Number.isSafeInteger(entry.createdAt) ? entry.createdAt : null;
      if (at !== null && (oldest === null || at < oldest)) oldest = at;
      if (entry.productRefusal) refused = true;
      for (const id of entryProducts(entry)) productIds.add(id);
    }
    return {
      count: pending.length,
      oldest,
      ageHours: oldest === null ? null : Math.floor((Date.now() - oldest) / 3600000),
      productCount: productIds.size,
      products: [...productIds].slice(0, 5),
      refused,
    };
  }

  // Contrôle à la demande dans une seule transaction de lecture. La file
  // d'envoi est paginée à 100, le diagnostic doit compter toutes les opérations.
  async function inspectLocal() {
    const data = await DB.readSnapshot([...protectedStores,'settings','syncQueue']);
    const {products,stock,lots,movements,syncQueue,settings} = data;
    const project = String(settings.find(s=>s.key==='supabase_url')?.value || '').trim().replace(/\/+$/,'');
    const pending = syncQueue.filter(entry=>entry.status==='stock_pending');
    const operationIds = new Set(pending.map(entry=>entry.operation?.id).filter(Boolean));
    const hasKey = !!String(settings.find(s=>s.key==='supabase_key')?.value || '').trim();
    const report = {
      products:products.length, stockRows:stock.length, lotRows:lots.length, movements:movements.length,
      // L'ancien import CSV pouvait marquer une fiche comme synchronisée
      // sans jamais recevoir la moindre version du serveur.
      legacyImports:products.filter(p => Object.hasOwn(p,'_importQty') && p._synced === true &&
        !p._stockOp && !Object.hasOwn(p,'_serverVersion') && p.updatedAt == null).length,
      configuration:project && hasKey ? 'configured' : project || hasKey ? 'incomplete' : 'local',
      pending:pending.length, pendingWithoutProject:pending.filter(entry=>!entry.project).length,
      pendingDetails:pending.slice(0,5).map(entry=>describePending(entry, project)),
      pendingRows:{products:0,stock:0,lots:0,movements:0},
      pendingDeletes:syncQueue.filter(entry=>entry.status==='pending' && entry.type==='delete' && protects(entry.storeName)).length,
      wrongProject:pending.filter(entry=>entry.project && entry.project!==project).length,
      noOperation:0, conflicts:0, mismatch:0, missingLots:0, invalidHead:0, invalidHistory:0,
      noOperationByStore:{}, affectedProductIds:0, missingProductId:0,
      withoutHead:0, withoutBefore:0
    };
    const affected = new Set();
    for (const name of protectedStores) {
      const counts = {unconfirmed:0, missingOperation:0};
      report.noOperationByStore[name] = counts;
      for (const row of data[name]) {
        if (row._stockConflict) report.conflicts++;
        // L'ancien envoi ligne par ligne n'a pas de numéro d'opération.
        // Un lien explicite vers une opération absente est un cas distinct.
        if (row._stockOp) {
          if (operationIds.has(row._stockOp)) {
            report.pendingRows[name]++;
            continue;
          }
          counts.missingOperation++;
        } else {
          if (row._synced !== false) continue;
          counts.unconfirmed++;
        }
        report.noOperation++;
        const productId = name === 'products' ? row.id : row.productId;
        if (validId(productId)) affected.add(productId);
        else report.missingProductId++;
      }
    }
    report.affectedProductIds = affected.size;
    const missing = StockLedger.unlinked(products,stock,lots);
    report.unlinked = missing.length;
    report.unlinkedUnits = missing.reduce((sum,row)=>sum+row.units,0);
    const describe = StockLedger.stockIndex(stock,lots);
    for (const product of products) {
      const info = describe(product);
      if (info.stockMismatch && !info.syncConflict) report.mismatch++;
      if (info.currentStock>0 && !info.lots.length) report.missingLots++;
    }
    const ids = new Set(products.map(p=>p.id));
    const byId = new Map(movements.map(m=>[m.id,m]));
    report.unlinkedMovements = 0;
    for (const movement of movements) {
      if (!ids.has(movement.productId)) report.unlinkedMovements++;
      if (movement.stockBefore == null) { report.withoutBefore++; continue; }
      const prev = byId.get(movement.previousMovementId);
      if (!Number.isSafeInteger(movement.quantity) || !Number.isSafeInteger(movement.stockBefore) ||
          movement.stockBefore+movement.quantity!==movement.stockAfter ||
          (movement.previousMovementId!=null && (!prev || prev.id===movement.id ||
            prev.productId!==movement.productId || prev.stockAfter!==movement.stockBefore))) report.invalidHistory++;
    }
    for (const row of stock) {
      if (row.lastMovementId == null) { report.withoutHead++; continue; }
      const last = byId.get(row.lastMovementId);
      if (!last || last.productId!==row.productId || last.stockAfter!==row.quantity) report.invalidHead++;
    }
    return report;
  }

  return { protects, merge, send, warn, flush, pendingOperations, pendingAlert, inspectLocal };
})();
