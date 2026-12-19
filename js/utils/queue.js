/**
 * OrdiveX - OperationQueue v1.0
 * File d attente persistante (IndexedDB) pour les operations offline
 *
 * Les entrées SYNC_STORE demandent un passage global. Les opérations
 * stock_pending portent leurs propres données et leur accusé de réception.
 * Seul StockSync peut les retirer de la file après confirmation du serveur.
 */

const OperationQueue = (function () {

  const STORE_NAME = 'syncQueue';
  const MAX_RETRIES = 5;

  // Ouvre la base IDB via la fonction centrale db.js
  function _getDB() {
    if (window.DB && typeof window.DB.initDB === 'function') {
      return window.DB.initDB();
    }
    return Promise.reject(new Error('[Queue] DB non initialise'));
  }

  // Ecrire une operation dans la file
  async function enqueue(type, payload, meta) {
    meta = meta || {};
    const db = await _getDB();
    return new Promise(function (resolve, reject) {
      const tx = db.transaction([STORE_NAME], 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const op = {
        id: 'op_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
        type: type,
        payload: payload,
        meta: meta,
        status: 'pending',
        retries: 0,
        createdAt: Date.now(),
        updatedAt: Date.now()
      };
      var req = store.add(op);
      req.onsuccess = function () { resolve(op); };
      req.onerror = function () { reject(req.error); };
    });
  }

  // Lire toutes les operations en attente ou en erreur (PAS les 'failed' —
  // celles-ci ont epuise leurs tentatives automatiques, voir getFailed()).
  async function getPending(includeInterrupted = false) {
    const database = db || await _getDB();
    return new Promise((resolve, reject) => {
      const tx = database.transaction(STORE_NAME, 'readonly');
      const index = tx.objectStore(STORE_NAME).index('status');
      const states = includeInterrupted ? ['pending','error','processing'] : ['pending','error'];
      const reads = states.map(state => index.getAll(state));
      tx.onabort = () => reject(tx.error);
      tx.oncomplete = () => resolve(reads.flatMap(req => req.result)
        .filter(op => op.retries < MAX_RETRIES));
    });
  }

  // Lire les operations definitivement en echec (Lot 3 hardening — F22).
  // Ces operations ne sont JAMAIS supprimees automatiquement : elles restent
  // visibles (futur module Diagnostic, Lot 6) jusqu'a resolution explicite
  // (retry manuel via retryFailed(), ou nettoyage manuel assume par un humain).
  async function getFailed() {
    const db = await _getDB();
    return new Promise(function (resolve, reject) {
      var results = [];
      var tx = db.transaction([STORE_NAME], 'readonly');
      var store = tx.objectStore(STORE_NAME);
      var req = store.openCursor();
      req.onsuccess = function (e) {
        var cursor = e.target.result;
        if (!cursor) { resolve(results); return; }
        var op = cursor.value;
        if (op.status === 'failed') results.push(op);
        cursor.continue();
      };
      req.onerror = function () { reject(req.error); };
    });
  }

  // Remettre manuellement une operation 'failed' dans la file (Lot 3 — F22).
  // Reinitialise le compteur de tentatives : un retry manuel merite un
  // nouveau cycle complet de backoff, pas de repartir immediatement au max.
  async function retryFailed(id) {
    const db = await _getDB();
    return new Promise(function (resolve, reject) {
      var tx = db.transaction([STORE_NAME], 'readwrite');
      var store = tx.objectStore(STORE_NAME);
      var getReq = store.get(id);
      getReq.onsuccess = function () {
        var op = getReq.result;
        if (!op || op.status !== 'failed') { resolve(false); return; }
        op.status = 'pending';
        op.retries = 0;
        op.updatedAt = Date.now();
        var putReq = store.put(op);
        putReq.onsuccess = function () { resolve(true); };
        putReq.onerror = function () { reject(putReq.error); };
      };
      getReq.onerror = function () { reject(getReq.error); };
    });
  }

  // Mettre a jour le statut d une operation.
  // Lot 3 hardening (F22) : une operation qui epuise ses tentatives passe
  // desormais explicitement a 'failed' (etat terminal, jamais supprime
  // automatiquement) au lieu de rester indefiniment en 'error' — un statut
  // qui, avant, la rendait juste invisible de getPending() sans jamais
  // rien signaler nulle part.
  async function updateStatus(id, status, error) {
    const db = await _getDB();
    return new Promise(function (resolve, reject) {
      var tx = db.transaction([STORE_NAME], 'readwrite');
      var store = tx.objectStore(STORE_NAME);
      var getReq = store.get(id);
      getReq.onsuccess = function () {
        var op = getReq.result;
        if (!op) { resolve(); return; }
        op.updatedAt = Date.now();
        if (error) op.lastError = String(error);
        if (status === 'error') {
          op.retries = (op.retries || 0) + 1;
          op.status = op.retries >= MAX_RETRIES ? 'failed' : 'error';
          if (op.status === 'failed') {
            op.failedAt = Date.now();
            console.error('[Queue] Operation definitivement en echec apres ' + op.retries + ' tentatives : ' + op.type + ' (' + op.id + ') — ' + (op.lastError || 'erreur inconnue'));
          }
        } else {
          op.status = status;
        }
        var putReq = store.put(op);
        putReq.onsuccess = function () { resolve(); };
        putReq.onerror = function () { reject(putReq.error); };
      };
      getReq.onerror = function () { reject(getReq.error); };
    });
  }

  // Supprimer les operations terminees (nettoyage)
  async function cleanDone() {
    const db = await _getDB();
    return new Promise(function (resolve) {
      var tx = db.transaction([STORE_NAME], 'readwrite');
      var store = tx.objectStore(STORE_NAME);
      var req = store.openCursor();
      req.onsuccess = function (e) {
        var cursor = e.target.result;
        if (!cursor) { resolve(); return; }
        var op = cursor.value;
        // Supprimer UNIQUEMENT les operations reellement terminees avec
        // succes, apres 24h de securite. Lot 3 hardening (F22) : les
        // operations en echec definitif ('failed', ou d'anciens 'error'
        // ayant deja epuise MAX_RETRIES avant ce correctif) ne sont PLUS
        // JAMAIS supprimees automatiquement — elles sont migrees vers
        // 'failed' si besoin (jamais effacees) pour rester visibles et
        // retentables manuellement (retryFailed) via le futur Diagnostic.
        var isDone = op.status === 'done' && (Date.now() - op.updatedAt > 86400000);
        if (isDone) {
          cursor.delete();
        } else if (op.status === 'error' && op.retries >= MAX_RETRIES) {
          op.status = 'failed';
          op.failedAt = op.failedAt || Date.now();
          cursor.update(op);
        }
        cursor.continue();
      };
      req.onerror = function () { resolve(); }; // silencieux
    });
  }

  // Compter les operations en attente (pour le badge UI)
  async function countPending() {
    // Les opérations de stock sont envoyées exclusivement par StockSync.flush.
    // Compter par index sans relire toutes les lignes des tickets.
    const database = db || await _getDB();
    return new Promise((resolve, reject) => {
      const tx = database.transaction(STORE_NAME, 'readonly');
      const index = tx.objectStore(STORE_NAME).index('status');
      const requests = ['pending', 'error', 'stock_pending'].map(status => index.count(status));
      tx.onabort = () => reject(tx.error);
      tx.oncomplete = () => resolve(requests.reduce((sum, req) => sum + req.result, 0));
    });
  }

  // ─────────────────────────────────────────────────
  // PROCESSEUR PRINCIPAL
  // Lance le traitement de la file quand on revient en ligne
  // ─────────────────────────────────────────────────
  let processing = null;

  // Seules les demandes présentes au départ sont concernées. Une autre fenêtre
  // a pu finir le travail ou une nouvelle saisie a pu arriver pendant l'envoi.
  function finishBatch(batch, error) {
    if (!batch.length) return Promise.resolve();
    return new Promise((resolve,reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      for (const before of batch) {
        const request = store.get(before.id);
        request.onsuccess = () => {
          const op = request.result;
          if (op?.type !== 'SYNC_STORE' || op.status !== before.status ||
              op.updatedAt !== before.updatedAt || op.retries !== before.retries) return;
          op.updatedAt = Date.now();
          if (!error) {
            op.status = 'done';
            delete op.lastError;
          } else {
            op.lastError = error.message || 'Échec de synchronisation';
            op.retries++;
            op.status = op.retries >= MAX_RETRIES ? 'failed' : 'error';
            if (op.status === 'failed') op.failedAt = op.updatedAt;
          }
          store.put(op);
        };
      }
    });
  }

  async function syncBatch(isManual) {
    if (!navigator.onLine || !window.DB?._internalSyncToSupabase) return false;
    const batch = (await getPending(true)).filter(op => op.type === 'SYNC_STORE');
    // Même sans notification, un ticket de stock peut attendre une confirmation.
    try {
      if (!await window.DB._internalSyncToSupabase(isManual)) return false;
    } catch (err) {
      // Un refus du premier ticket de stock précède l'envoi des autres
      // tables. Ne pas épuiser les tentatives de celles qui n'ont pas été lues.
      if (err?.code !== 'STOCK_PRODUCT_CONFLICT') await finishBatch(batch, err);
      throw err;
    }
    await finishBatch(batch);
    if (batch.length) cleanDone().catch(() => {});
    return true;
  }

  function process(isManual = false) {
    if (!processing) processing = syncBatch(isManual).finally(() => { processing = null; });
    return processing;
  }

  // ─────────────────────────────────────────────────
  // DEMARRAGE AUTO
  // ─────────────────────────────────────────────────
  function start() {
    // Exposer l'ancien trigger pour compatibilité de signature
    window._triggerQueueProcess = function() {
      if (window.NM && typeof window.NM.requestSync === 'function') {
        window.NM.requestSync();
      } else {
        setTimeout(() => process().catch(err => console.warn('[Queue]', err.message)), 2000);
      }
    };

    // Nettoyage periodique des ops mortes (toutes les heures)
    setInterval(cleanDone, 3600000);

    console.log('[Queue] File d attente operationnelle');
  }

  return {
    enqueue: enqueue,
    getPending: getPending,
    getFailed: getFailed,
    retryFailed: retryFailed,
    updateStatus: updateStatus,
    countPending: countPending,
    process: process,
    cleanDone: cleanDone,
    start: start
  };

})();

window.OperationQueue = OperationQueue;
