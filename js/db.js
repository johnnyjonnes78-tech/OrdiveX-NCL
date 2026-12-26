/**
 * OrdiveX — Database Engine
 * IndexedDB offline-first storage layer
 * Handles all local data persistence with sync queue
 */

// ═══════════════════════════════════════════════════════════════════
// PRODUCTION ERROR SILENCER — DOIT ÊTRE TOUT EN HAUT pour intercepter
// les erreurs dès le chargement des scripts (avant supabase.min.js)
// ═══════════════════════════════════════════════════════════════════
(function () {
  var _origError = console.error;
  var _origWarn = console.warn;
  var _patterns = [
    'ERR_INTERNET', 'Failed to fetch', 'NetworkError', 'net::ERR_',
    'refresh_token', 'WebSocket connection', 'AuthRetryable',
    'was not released within', 'Lock "lock:sb-', 'Forcefully acquiring',
    'Failed to load resource', 'FetchEvent', 'Failed to convert',
    'Failed to decode downloaded font', 'AuthSessionMissing',
    'Auth session missing', 'signInAnonymously', 'Unauthorized',
    '401 (Unauthorized)', '400 (Bad Request)', 'Bad Request',
    'CORS', 'AbortError', 'TypeError: Load failed',
    'The user aborted a request', 'CHANNEL_ERROR',
    'AudioContext', 'Realtime send()', 'InvalidStateError',
    'beforeinstallpromptevent', 'IDBRequest'
  ];
  function _isNoise(args) {
    var s = Array.prototype.join.call(args, ' ');
    for (var i = 0; i < _patterns.length; i++) {
      if (s.indexOf(_patterns[i]) !== -1) return true;
    }
    return false;
  }
  console.error = function () { if (!_isNoise(arguments)) _origError.apply(console, arguments); };
  console.warn = function () { if (!_isNoise(arguments)) _origWarn.apply(console, arguments); };

  // ── FILET DE SÉCURITÉ GLOBAL — empêche les Uncaught de crasher l'app ──
  window.addEventListener('error', function (e) {
    var msg = (e.message || '') + ' ' + (e.filename || '');
    if (_isNoise([msg])) { e.preventDefault(); return; }
  });
  window.addEventListener('unhandledrejection', function (e) {
    var msg = String(e.reason?.message || e.reason || '');
    if (_isNoise([msg])) { e.preventDefault(); return; }
  });
})();

// ═══════════════════════════════════════════════════════════════════
// FETCH INTERCEPTOR — Bloque les requêtes Supabase quand offline
// Empêche les "Failed to load resource: net::ERR_INTERNET_DISCONNECTED"
// qui sont des logs Chrome impossibles à supprimer autrement
// ═══════════════════════════════════════════════════════════════════
(function () {
  var _origFetch = window.fetch;
  window.fetch = function (url, opts) {
    // Vérifier l'état OFFLINE via NM (source de vérité unique)
    var nmOffline = window.NM && typeof window.NM.isOnline === 'function' ? !window.NM.isOnline() : false;
    var osOffline = !navigator.onLine;
    var isOffline = osOffline || nmOffline;
    var urlStr = (typeof url === 'string') ? url : (url && url.url ? url.url : '');
    var isSupabase = urlStr.indexOf('supabase') !== -1 || urlStr.indexOf('gohfpvvmxsoujpnbmtcl') !== -1;

    // Bloquer immédiatement si offline et requête Supabase non-critique
    // Double vérification : NM.isOnline() OU navigator.onLine === false
    // Cela attrape aussi le cas où le réseau tombe PENDANT un état SYNCING
    // (ex: Supabase auth refresh_token qui échoue avec ERR_NETWORK_IO_SUSPENDED)
    var hardOffline = !navigator.onLine;
    if ((isOffline || hardOffline) && isSupabase && !(opts && opts._bypassOfflineGuard)) {
      window._lastSupabaseFetchFailedTime = Date.now();
      // Si le NM ne sait pas encore qu'on est offline, le notifier
      if (hardOffline && !isOffline && window.NM && typeof window.NM.handleFetchFailure === 'function') {
        window.NM.handleFetchFailure(new Error('navigator.onLine is false'));
      }
      return Promise.resolve(new Response(JSON.stringify({ data: null, error: { message: 'offline' } }), {
        status: 200, headers: { 'Content-Type': 'application/json' }
      }));
    }

    return _origFetch.apply(this, arguments).then(function (res) {
      if (isSupabase && window.NM) {
        if (res.ok || (res.status >= 400 && res.status < 500)) {
          if (typeof window.NM.handleFetchSuccess === 'function') {
            window.NM.handleFetchSuccess();
          }
        } else {
          window._lastSupabaseFetchFailedTime = Date.now();
          // Si res.ok est false et que ce n'est pas une erreur client (donc 5xx ou autre),
          // c'est une déconnexion serveur/réseau logique. On le signale au NetworkManager.
          if (typeof window.NM.handleFetchFailure === 'function') {
            window.NM.handleFetchFailure(new Error('Erreur HTTP ' + res.status), res.status);
          }
        }
      }
      return res;
    }).catch(function (err) {
      if (isSupabase) {
        window._lastSupabaseFetchFailedTime = Date.now();
      }
      if (isSupabase && window.NM && typeof window.NM.handleFetchFailure === 'function') {
        // Laisser le NM classifier l'erreur (réseau vs. serveur vs. auth)
        window.NM.handleFetchFailure(err, null);
      }
      throw err;
    });
  };
})();

// ═══════════════════════════════════════════════════════════════════
// WEBSOCKET INTERCEPTOR — Bloque les tentatives de reconnexion realtime
// de Supabase en cas de hors-ligne pour éviter les erreurs rouges dans la console.
// ═══════════════════════════════════════════════════════════════════
(function () {
  var _origWebSocket = window.WebSocket;
  window.WebSocket = function (url, protocols) {
    var nmOffline = window.NM && typeof window.NM.isOnline === 'function' ? !window.NM.isOnline() : false;
    var osOffline = !navigator.onLine;
    var fetchFailedRecently = (Date.now() - (window._lastSupabaseFetchFailedTime || 0)) < 10000;
    var isOffline = osOffline || nmOffline || fetchFailedRecently;
    var urlStr = typeof url === 'string' ? url : '';
    
    if (isOffline && (urlStr.indexOf('supabase') !== -1 || urlStr.indexOf('gohfpvvmxsoujpnbmtcl') !== -1)) {
      throw new Error('WebSocket blocked: network offline');
    }
    
    // Si protocols est passé, l'appliquer correctement (le constructeur natif est strict)
    if (protocols) {
      return new _origWebSocket(url, protocols);
    }
    return new _origWebSocket(url);
  };
  window.WebSocket.prototype = _origWebSocket.prototype;
})();


const DB_NAME = 'OrdiveXDB';
const DB_VERSION = 9;

const STORES = {
  products: 'products',
  lots: 'lots',
  stock: 'stock',
  movements: 'movements',
  suppliers: 'suppliers',
  purchaseOrders: 'purchaseOrders',
  sales: 'sales',
  saleItems: 'saleItems',
  prescriptions: 'prescriptions',
  patients: 'patients',
  users: 'users',
  sessions: 'sessions',
  alerts: 'alerts',
  syncQueue: 'syncQueue',
  auditLog: 'auditLog',
  settings: 'settings',
  cashRegister: 'cashRegister',
  returns: 'returns',
  invoices: 'invoices',
  shifts: 'shifts',
  inventories: 'inventories',
  inventoryAdjustments: 'inventoryAdjustments',
  insurances: 'insurances',
  insurancePayments: 'insurancePayments',
  prep_transfers: 'prep_transfers',
};

let db = null;
let _supabaseInstance = null;

// App state manager
// Device Identity — ID unique déterministe basé sur l'empreinte du navigateur
// L'ID reste le MÊME pour le même appareil/navigateur, même si localStorage est vidé
function _generateStableDeviceId() {
  var fingerprint = [
    navigator.userAgent,
    screen.width + 'x' + screen.height,
    screen.colorDepth,
    Intl.DateTimeFormat().resolvedOptions().timeZone,
    navigator.language,
    navigator.hardwareConcurrency || 0
  ].join('|');
  // Simple hash FNV-1a
  var hash = 0x811c9dc5;
  for (var i = 0; i < fingerprint.length; i++) {
    hash ^= fingerprint.charCodeAt(i);
    hash = (hash * 0x01000193) >>> 0;
  }
  return 'DEV_' + hash.toString(36).toUpperCase();
}

// ── Générateur d'ID résistant aux collisions inter-appareils ET inter-onglets ──
// (Lot 1, étendu Lot 4 hardening — F10, F11)
//
// Les stores IndexedDB utilisent un compteur autoIncrement LOCAL à chaque
// appareil (voir createObjectStore plus bas). Deux appareils différents
// peuvent donc générer le même id pour deux enregistrements différents ;
// comme la synchro pousse via upsert(onConflict:'id'), l'un écrase
// silencieusement l'autre côté serveur (cause racine confirmée sur les
// factures — audit "AUDIT PRIORITAIRE" v9.9.x, ids dupliqués/manquants
// constatés en production). id = timestamp_ms * 1000 + empreinte_appareil
// (0-999). Reste un BIGINT compatible avec les colonnes existantes (pas de
// migration de schéma), et ne collisionne jamais avec les anciens id
// séquentiels (bien plus petits) — les enregistrements historiques restent
// intacts. Vérifié : 1.79e12(2026)*1000 ≈ 1.79e15, bien sous
// Number.MAX_SAFE_INTEGER (9.007e15) et sous la limite BIGINT Postgres
// (9.2e18) — marge valable jusqu'à l'an ~2255.
//
// Horloge système incorrecte (F11) : une horloge remise à l'epoch Unix
// (pile CMOS morte — panne réelle et documentée sur du matériel de bureau
// vieillissant) ferait remonter Date.now() près de 1970, produisant un id
// proche des anciens id séquentiels historiques — collision réintroduite.
// ID_EPOCH_FLOOR ancre le calcul à une date fixe post-déploiement : même
// une horloge à zéro ne peut plus produire un id dans la zone historique.
// Une horloge dans le FUTUR reste inoffensive (id juste "en avance", jamais
// de collision) — limitation documentée, pas un risque de collision.
const ID_EPOCH_FLOOR = 1735689600000; // 2025-01-01T00:00:00Z

// ── Marge d'horloge du pull incrémental ────────────────────────────────────
// Le repère du pull delta est l'horloge LOCALE (pullSince = Date.now()), alors
// que les "updatedAt" comparés sont écrits par l'horloge des AUTRES postes.
// Avec l'ancienne marge d'une minute, un poste dont l'horloge retardait de
// plus de 60 s voyait ses écritures passer définitivement sous le repère des
// autres : la fiche partait bien vers Supabase, mais aucun autre poste ne la
// lisait jamais — symptôme signalé en production (« A a créé le médicament,
// B ne le voit pas, même avec une bonne connexion »). Aucune nouvelle
// tentative n'est possible puisque la requête elle-même exclut la ligne.
//
// Avec des horodatages écrits par les postes eux-mêmes, aucun repère n'est à
// l'abri d'une dérive arbitraire : la seule défense est que la marge dépasse
// la dérive plausible. 24 h couvre une journée entière de décalage, y compris
// une horloge remise à zéro en cours de journée. Le coût est borné et connu :
// chaque pull incrémental relit les changements du dernier jour au lieu de la
// dernière minute — négligeable face à un catalogue complet.
//
// La correction structurelle serait une colonne server_at remplie par le
// serveur (now()), qui supprimerait toute confiance accordée aux horloges,
// mais elle impose une migration de schéma sur chaque pharmacie.
const _PULL_CLOCK_MARGIN_MS = 24 * 60 * 60 * 1000;

// Stores dont la clé n'est pas un identifiant numérique partagé : 'settings'
// est indexé par 'key', 'shifts' porte un identifiant texte fourni par l'app,
// 'syncQueue' et 'sessions' ne quittent jamais l'appareil. Aucun identifiant
// anti-collision ne doit leur être injecté (voir dbAdd).
const _LOCAL_KEY_STORES = ['settings', 'syncQueue', 'sessions', 'shifts'];

// Multi-onglets (F10) : le compteur anti-collision était une variable de
// module — donc propre à CHAQUE ONGLET. Deux onglets du même appareil
// partagent pourtant la même empreinte (même navigator.userAgent, même
// écran, etc.) : deux ventes créées dans la même milliseconde sur 2 onglets
// du même poste pouvaient collisionner sans qu'aucun des deux ne le sache.
// Le compteur est donc désormais partagé via localStorage (synchrone,
// commun à tous les onglets de la même origine), protégé par la Web Locks
// API quand disponible pour une exclusion mutuelle réelle entre onglets.
//
// "Ne stocke jamais une information critique uniquement dans localStorage
// si sa perte peut compromettre l'unicité" : localStorage n'est ici QUE
// pour la coordination MULTI-ONGLETS — la protection contre l'auto-
// collision reste portée par _memLastSyncSafeId (variable de module,
// jamais perdue en cours de session) et par ID_EPOCH_FLOOR. Si localStorage
// est vidé, corrompu ou totalement indisponible (mode privé strict, quota),
// _safeLocalStorageGet/_safeLocalStorageSet échouent silencieusement sans
// jamais lever d'exception : le générateur continue de fonctionner et de
// garantir l'unicité PAR ONGLET (le seul mécanisme qui redevient
// indisponible est la coordination ENTRE onglets — dégradation gracieuse,
// jamais un crash, documenté explicitement ici plutôt que supposé).
const _ID_STORAGE_KEY = 'pharma_last_sync_id';
const _ID_LOCK_NAME = 'ordivex_id_gen';
var _memLastSyncSafeId = 0;
var _sessionFallbackDeviceId = null; // si ni AppState.deviceId ni localStorage ne sont disponibles

function _safeLocalStorageGet(key) {
  try { return localStorage.getItem(key); } catch (e) { return null; }
}
function _safeLocalStorageSet(key, val) {
  try { localStorage.setItem(key, val); } catch (e) { /* best effort — quota plein, mode prive, etc. */ }
}
function _deviceIdSuffixForId() {
  var devId = (typeof AppState !== 'undefined' && AppState.deviceId) || _safeLocalStorageGet('pharma_device_id');
  if (!devId) {
    // Dernier repli : identifiant aléatoire figé pour la durée de l'onglet.
    // Ne dégrade QUE la disambiguïsation entre appareils dans ce cas extrême
    // (ni AppState ni localStorage disponibles) — l'unicité par onglet reste
    // garantie par _memLastSyncSafeId quel que soit ce repli.
    if (!_sessionFallbackDeviceId) _sessionFallbackDeviceId = 'NOLS_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
    devId = _sessionFallbackDeviceId;
  }
  var h = 0;
  for (var i = 0; i < devId.length; i++) { h = (h * 31 + devId.charCodeAt(i)) >>> 0; }
  return h % 1000;
}

function _computeNextSyncSafeId() {
  var ts = Math.max(Date.now(), ID_EPOCH_FLOOR);
  var base = ts * 1000 + _deviceIdSuffixForId();
  var lastRaw = _safeLocalStorageGet(_ID_STORAGE_KEY);
  var lastLS = lastRaw ? parseInt(lastRaw, 10) : 0;
  if (!Number.isFinite(lastLS) || lastLS < 0) lastLS = 0; // valeur corrompue -> ignorée, jamais une exception
  var last = Math.max(lastLS, _memLastSyncSafeId);
  var id = base <= last ? last + 1 : base;
  _memLastSyncSafeId = id; // toujours à jour, même si localStorage échoue juste après
  _safeLocalStorageSet(_ID_STORAGE_KEY, String(id));
  return id;
}

// Asynchrone : Web Locks (navigator.locks.request) n'a pas d'équivalent
// synchrone — c'est une contrainte de la plateforme, pas un choix. Chaque
// site d'appel se trouve déjà dans une fonction async (immédiatement suivi
// d'un `await DB.dbAdd/dbPut/dbTransactionBulk`), donc `await
// DB._generateSyncSafeId()` s'intègre sans changement d'architecture.
async function _generateSyncSafeId() {
  if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') {
    try {
      return await navigator.locks.request(_ID_LOCK_NAME, function () { return _computeNextSyncSafeId(); });
    } catch (e) {
      // Verrou refusé/indisponible (rare) : repli direct. L'unicité par
      // onglet reste garantie (_memLastSyncSafeId) ; seule l'exclusion
      // mutuelle STRICTE entre onglets pour la même milliseconde exacte
      // redevient "best effort" via le partage localStorage seul.
      return _computeNextSyncSafeId();
    }
  }
  // Navigateur sans Web Locks API (ancien / non-Chromium) : le partage par
  // localStorage reste actif, seule l'atomicité stricte n'est plus garantie
  // — fenêtre de course résiduelle documentée ci-dessus, pas un crash.
  return _computeNextSyncSafeId();
}

// ── Classification centralisée des erreurs IndexedDB (Lot 2 hardening — F28) ──
// dbAdd/dbPut/dbDelete résolvent silencieusement en `null` sur toute erreur
// IndexedDB (voir req.onerror/tx.onerror plus bas) : un DOMException
// QuotaExceededError n'était jusqu'ici pas distingué d'un autre échec, donc
// jamais signalé à l'utilisateur malgré un mécanisme de toast déjà écrit
// (js/utils/stability.js) mais qui ne peut jamais se déclencher puisqu'il
// attend un rejet de promesse qui ne survient jamais sur ce chemin.
const _KNOWN_IDB_ERRORS = ['QuotaExceededError', 'InvalidStateError', 'NotFoundError', 'ConstraintError', 'VersionError', 'AbortError'];
function _classifyIDBError(err) {
  const name = err && err.name;
  return _KNOWN_IDB_ERRORS.includes(name) ? name : 'UnknownError';
}
// Dernière erreur IndexedDB classifiée, tenue à jour pour le futur module
// Diagnostic (Lot 6) — pas de dépendance inverse, juste un point de lecture.
let _lastIDBError = null;
function _reportIDBError(storeName, operation, err) {
  const type = _classifyIDBError(err);
  _lastIDBError = { type, store: storeName, operation, message: err && err.message, timestamp: Date.now() };
  console.error(`[DB] ${operation} ${storeName} — ${type}${err && err.message ? ': ' + err.message : ''}`);
  if (type === 'QuotaExceededError' && typeof window !== 'undefined' && window.UI && typeof window.UI.toast === 'function') {
    // Un seul toast à la fois : évite le spam si plusieurs écritures échouent en rafale (ex. import CSV).
    if (!_reportIDBError._quotaToastAt || (Date.now() - _reportIDBError._quotaToastAt) > 15000) {
      _reportIDBError._quotaToastAt = Date.now();
      window.UI.toast(
        'Stockage local presque plein — cette opération n\'a pas pu être enregistrée. Libérez de l\'espace ou contactez votre administrateur.',
        'error', 10000
      );
    }
  }
  return type;
}

// Une écriture locale qui échoue DOIT remonter en erreur.
// Historique : dbAdd/dbPut résolvaient avec null, si bien que l'appelant
// continuait comme si l'enregistrement avait réussi — une vente, un mouvement
// de caisse ou une ordonnance pouvait disparaître avant même d'entrer dans la
// file de synchronisation, sans aucune trace. Plusieurs parties du code
// avaient pourtant été écrites en attendant ce rejet et ne pouvaient jamais
// s'exécuter : le réessai automatique des erreurs transitoires et l'alerte de
// quota de js/utils/stability.js, ainsi que la garde sur la contrainte
// d'unicité de l'instantané quotidien (js/pages/alerts-engine.js).
// Le message porte le nom de l'erreur : ces gardes le testent (quota,
// constraint, transaction).
function _idbWriteError(storeName, operation, err) {
  const type = _reportIDBError(storeName, operation, err);
  const error = new Error(type + ' — écriture impossible (' + operation + ' sur ' + storeName + ')' +
    (err && err.message ? ' : ' + err.message : ''));
  error.name = type;
  error.store = storeName;
  error.operation = operation;
  return error;
}

// ── Bannière de blocage IndexedDB (Lot 2 hardening — F29) ──
// Autonome vis-à-vis de UI.js : initDB() s'exécute avant que ui.js soit
// chargé/exécuté (voir ordre des <script> dans index.html), on ne peut donc
// pas dépendre de UI.toast() à ce stade du démarrage.
function _showIDBBlockedBanner(timedOut) {
  if (typeof document === 'undefined') return;
  let el = document.getElementById('idb-blocked-banner');
  if (!el) {
    el = document.createElement('div');
    el.id = 'idb-blocked-banner';
    el.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:99999;background:#B3261E;color:#fff;padding:14px 20px;font:14px/1.4 -apple-system,Segoe UI,Roboto,sans-serif;text-align:center;box-shadow:0 2px 8px rgba(0,0,0,.3)';
    document.body?.appendChild(el);
  }
  el.innerHTML = timedOut
    ? '⚠ OrdiveX attend toujours la fermeture d\'un autre onglet. Fermez tous les autres onglets/fenêtres OrdiveX ouverts sur cet appareil. '
      + '<button onclick="location.reload()" style="margin-left:10px;background:#fff;color:#B3261E;border:none;padding:4px 12px;border-radius:6px;cursor:pointer;font-weight:600">Recharger</button>'
    : '⚠ OrdiveX attend la fermeture d\'un autre onglet pour terminer une mise à jour. Fermez les autres onglets OrdiveX ouverts sur cet appareil.';
}
function _hideIDBBlockedBanner() {
  if (typeof document === 'undefined') return;
  const el = document.getElementById('idb-blocked-banner');
  if (el) el.remove();
}

var _stableId = _generateStableDeviceId();
// Forcer la migration vers l'ID stable — supprimer l'ancien aléatoire
var _oldDeviceId = localStorage.getItem('pharma_device_id');
if (_oldDeviceId && _oldDeviceId !== _stableId) {
  // Ancien ID aléatoire détecté — on le remplace et on nettoie
  localStorage.setItem('pharma_device_id', _stableId);
  // Supprimer l'ancienne entrée de Supabase au prochain sync
  localStorage.setItem('pharma_old_device_key', 'device_status_' + _oldDeviceId);
} else if (!_oldDeviceId) {
  localStorage.setItem('pharma_device_id', _stableId);
}
if (!localStorage.getItem('pharma_device_name')) {
  var isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry/i.test(navigator.userAgent);
  localStorage.setItem('pharma_device_name', isMobile ? 'Mobile Pharmacien' : 'PC Principal');
}

const AppState = {
  currentUser: null,
  currentPage: 'dashboard',
  theme: 'light',
  pendingSyncCount: 0,
  deviceId: localStorage.getItem('pharma_device_id'),
  deviceName: localStorage.getItem('pharma_device_name'),
};
Object.defineProperty(AppState, 'isOnline', {
  get() { return window.NM && typeof window.NM.isOnline === 'function' ? window.NM.isOnline() : navigator.onLine; },
  set(val) {}
});
Object.defineProperty(AppState, '_confirmedOffline', {
  get() { return window.NM && window.NM.state ? (window.NM.state === 'OFFLINE' || window.NM.state === 'RETRYING') : false; },
  set(val) {}
});

let _realtimeSubscription = null;
let _realtimeTimeout = null;
let _broadcastChannel = null;
let _broadcastPullTimer = null;

// ── Connexion Resilience Engine ──
let _connectivityDebounceTimer = null;
let _lastConnState = navigator.onLine;
let _reconnectAttempts = 0;
const _MAX_RECONNECT_DELAY = 60000; // 60s max
let _realtimeCooldown = false;
let _lastLogMessages = {};

// Empêche les logs répétitifs (même message dans les 30 dernières secondes)
function _logOnce(level, msg) {
  const now = Date.now();
  if (_lastLogMessages[msg] && (now - _lastLogMessages[msg]) < 30000) return;
  _lastLogMessages[msg] = now;
  if (level === 'warn') console.warn(msg);
  else console.log(msg);
}

// Calcul du délai de backoff exponentiel
function _getBackoffDelay() {
  const base = 5000; // 5 secondes
  const delay = Math.min(base * Math.pow(2, _reconnectAttempts), _MAX_RECONNECT_DELAY);
  return delay;
}

// ═══════════════════════════════════════════════════════════════════
// LIVE UI REFRESH ENGINE — Synchronisation visuelle temps réel
// Rafraîchit automatiquement la page affichée quand un changement
// arrive d'un autre appareil via Supabase Realtime ou Pull.
// ═══════════════════════════════════════════════════════════════════
let _uiRefreshTimer = null;
let _pendingUIStores = new Set();
const _recentlySyncedIds = new Map();

function _markAsSynced(storeName, id) {
  if (id == null) return;
  _recentlySyncedIds.set(`${storeName}:${id}`, Date.now());
}

function _wasRecentlySynced(storeName, id) {
  if (id == null) return false;
  const key = `${storeName}:${id}`;
  const ts = _recentlySyncedIds.get(key);
  if (!ts) return false;
  if (Date.now() - ts > 10000) { _recentlySyncedIds.delete(key); return false; }
  return true;
}

// Nettoyage périodique du cache anti-écho
setInterval(() => {
  const now = Date.now();
  for (const [key, ts] of _recentlySyncedIds) {
    if (now - ts > 15000) _recentlySyncedIds.delete(key);
  }
}, 30000);

// Nettoyage périodique des tombstones de suppression déjà confirmées côté
// Supabase (> 24h) — évite que syncQueue grossisse indéfiniment.
setInterval(async () => {
  try {
    const queue = await dbGetAll('syncQueue');
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    for (const t of queue) {
      if (t && t.type === 'delete' && t.status === 'synced' && (t.syncedAt || 0) < cutoff) {
        await dbDelete('syncQueue', t.id);
      }
    }
  } catch (e) { /* silencieux */ }
}, 60 * 60 * 1000);

const _pageStoreMap = {
  dashboard: ['sales', 'saleItems', 'stock', 'products', 'alerts', 'movements', 'returns'],
  pos: ['products', 'stock', 'lots'],  // Soft refresh POS (sans toucher le panier)
  products: ['products', 'stock', 'lots'],
  stock: ['stock', 'products', 'lots'],
  sales: ['sales', 'saleItems'],
  patients: ['patients'],
  prescriptions: ['prescriptions'],
  suppliers: ['suppliers'],
  alerts: ['alerts'],
  caisse: ['cashRegister', 'sales'],
  traceability: ['movements', 'lots', 'products'],
  returns: ['returns', 'sales'],
  settings: ['users'],
  metrics: ['sales', 'saleItems', 'products', 'stock'],
};

function _notifyUIChange(storeName) {
  _pendingUIStores.add(storeName);
  if (_uiRefreshTimer) clearTimeout(_uiRefreshTimer);
  const currentPage = window.Router?.currentPage;
  const delay = (currentPage === 'pos' || currentPage === 'stock') ? 50 : 300;
  _uiRefreshTimer = setTimeout(() => {
    _uiRefreshTimer = null;
    const stores = new Set(_pendingUIStores);
    _pendingUIStores.clear();
    try {
      if (window._invalidateDashCache) window._invalidateDashCache();
      if (window._invalidateMetricsCache) window._invalidateMetricsCache();
      const page = window.Router?.currentPage;
      if (!page || page === 'login' || page === 'onboarding') return;

      // Invalider le cache POS dès qu'un store pertinent change,
      // même si on n'est PAS sur la page POS actuellement.
      // Cela force un rechargement complet quand l'utilisateur y retourne.
      const stockRelated = stores.has('stock') || stores.has('products') || stores.has('lots');
      if (stockRelated && typeof window._posDataTime !== 'undefined') {
        window._posDataTime = 0;
      }

      // Soft refresh spécial pour le POS : ne pas toucher au panier/session
      if (page === 'pos') {
        const posStores = _pageStoreMap['pos'] || ['stock', 'products', 'lots'];
        if (posStores.some(s => stores.has(s)) || stockRelated) {
          _softRefreshPOS();
        }
        return;
      }
      const relevantStores = _pageStoreMap[page] || [];
      const hasRelevantChange = relevantStores.some(s => stores.has(s));
      if (hasRelevantChange) {
        _silentRefreshPage(page, [...stores]);
      }
    } catch (e) { /* silencieux */ }
  }, delay);
}

// Rafraîchissement silencieux : aucun flash visible pour l'utilisateur
// Pages capables de se mettre à jour sans réécrire leur DOM. Router.render()
// écrase innerHTML : sur un pull, cela coûtait le focus de la saisie en cours,
// le scroll, la page de pagination et la sélection multiple — plusieurs fois
// par minute sur les pages alimentées par le stock. Toute page ajoutée ici doit
// exposer sa fonction et ne rafraîchir que ses compteurs et ses lignes.
const _softRefreshers = {
  stock: { fn: '_softRefreshStock', warn: 'Lecture du stock indisponible. Quantités non actualisées.' },
  products: { fn: '_softRefreshProducts', warn: 'Lecture du catalogue indisponible. Fiches non actualisées.' },
  dashboard: { fn: '_softRefreshDashboard', warn: 'Lecture du tableau de bord indisponible. Indicateurs non actualisés.' },
};

function _silentRefreshPage(page, storeNames) {
  try {
    const container = document.getElementById('app-content');
    if (!container || !window.Router?.routes?.[page]) return;

    // Rafraîchissement ciblé quand la page en est capable : aucune réécriture
    // du DOM, donc aucun clignotement ni perte d'état.
    const soft = _softRefreshers[page];
    if (soft && typeof window[soft.fn] === 'function') {
      Promise.resolve(window[soft.fn]()).catch(error => {
        console.error('[Sync] Actualisation ciblée impossible (' + page + ')', error);
        window.UI?.toast?.(soft.warn, 'warning', 7000);
      });
      return;
    }

    // Empêcher le scroll reset et le flash pour les autres pages
    const scrollY = container.scrollTop || 0;
    const scrollX = container.scrollLeft || 0;
    // Verrouiller la hauteur du container pendant le render
    container.style.minHeight = container.offsetHeight + 'px';
    // Render dans le DOM existant (Router.render écrase innerHTML)
    window.Router.render(page);
    // Restaurer le scroll
    requestAnimationFrame(() => {
      container.scrollTop = scrollY;
      container.scrollLeft = scrollX;
      container.style.minHeight = '';
    });
  } catch (e) { /* silencieux */ }
}

// Rafraîchissement doux du POS : recharge le stock et les produits en fond
// sans jamais toucher au panier, aux sessions ou à l'état de la vente en cours.
async function _softRefreshPOS() {
  try {
    // Ne rien faire si le POS n'est pas visible
    if (window.Router?.currentPage !== 'pos') return;

    // refreshPOSData() dans pos.js re-fetche stock/lots/products
    // depuis IndexedDB, met à jour posStock/posProducts (variables locales
    // à pos.js), puis appelle refreshGrid() + refreshCartUI()
    if (typeof window.refreshPOSData === 'function') {
      await window.refreshPOSData();
    }
    if (typeof window.refreshCartUI === 'function') {
      window.refreshCartUI();
    }
    if (typeof window.refreshTotals === 'function') {
      window.refreshTotals();
    }
  } catch (e) { /* silencieux — ne pas crasher le POS */ }
}

let _lastSessionCheck = 0;
let _clientOpening = null;
let _lastTerminalWarning = 0;
async function getSupabaseClient() {
  // Au retour du réseau, le pull et l'envoi partagent la même session.
  if (!_clientOpening) {
    _clientOpening = _openSupabaseClient().finally(() => { _clientOpening = null; });
  }
  return _clientOpening;
}

async function _ensureSupabaseSession(client) {
  const {data, error} = await client.auth.getSession();
  if (error) throw error;
  if (!data?.session) {
    const result = await client.auth.signInAnonymously();
    if (result.error || !result.data?.session) throw result.error || new Error('Session indisponible.');
  }
  _lastSessionCheck = Date.now();
}

async function _openSupabaseClient() {
  // Guard strict : si hors-ligne, retourner l'instance existante sans détruire ni recréer
  // (détruire = forcer une recréation = Multiple GoTrueClient warnings)
  if (!navigator.onLine || AppState._confirmedOffline) {
    if (_supabaseInstance) {
      // Suspendre le refresh token silencieusement sans détruire l'instance
      try { _supabaseInstance.auth?.stopAutoRefresh?.(); } catch (e) { }
    }
    return null;
  }

  if (_supabaseInstance) {
    if (!_lastSessionCheck || Date.now() - _lastSessionCheck > 300000) {
      try { await _ensureSupabaseSession(_supabaseInstance); }
      catch (_) { _lastSessionCheck = 0; return null; }
    }
    return _supabaseInstance;
  }

  try {
    const settings = await dbGetAll('settings');
    const url = settings.find(s => s.key === 'supabase_url')?.value;
    const key = settings.find(s => s.key === 'supabase_key')?.value;

    if (url && key && window.supabase) {
      _supabaseInstance = window.supabase.createClient(url.trim(), key.trim(), {
        auth: {
          autoRefreshToken: true,
          detectSessionInUrl: false,
          persistSession: true,
        },
        realtime: {
          params: { eventsPerSecond: 1 },
          heartbeatIntervalMs: 60000,
          reconnectAfterMs: (tries) => Math.min(tries * 5000, 120000),
          timeout: 20000,
        }
      });
      try { await _ensureSupabaseSession(_supabaseInstance); }
      catch (_) { _lastSessionCheck = 0; return null; }

      // Lancer le broadcast APRÈS 3s — uniquement si connexion active
      setTimeout(() => {
        if (!navigator.onLine || AppState._confirmedOffline) return;
        try { _setupBroadcast(_supabaseInstance); } catch (e) { /* Broadcast optionnel */ }
      }, 3000);
      return _supabaseInstance;
    }
  } catch (e) { /* silencieux */ }
  return null;
}

async function terminalStatus(client) {
  const sb = client || await getSupabaseClient();
  if (!sb) throw new Error('Service inaccessible. Vérifiez la connexion et la configuration de cette pharmacie.');
  const { data, error } = await _withTimeout(sb.rpc('ordivex_terminal_status', {}), 5000);
  if (error?.code === 'PGRST202') {
    // Projet antérieur au registre des postes. Le serveur reste responsable de ses droits.
    const session = await sb.auth.getSession();
    const uid = session.data?.session?.user?.id;
    if (uid) return { uid, available:false };
  }
  if (error || !data?.uid || typeof data.allowed !== 'boolean' || typeof data.enforced !== 'boolean') {
    _lastSessionCheck = 0;
    throw new Error('Vérification du poste indisponible. Synchronisation suspendue, données locales conservées.');
  }
  return {uid:data.uid,allowed:data.allowed,enforced:data.enforced,available:true,
    employeeLogin:data.employeeLogin===true,registered:data.registered===true,employeeId:data.employeeId};
}

// Le blocage est désactivé (demande du 20/12/2026) : le contrôle de poste
// bloquait la connexion et la synchronisation sur des appareils légitimes —
// aucun poste ne doit plus jamais voir "Poste non autorisé" ni "Connexion
// employé nécessaire", quel que soit l'état du registre côté serveur.
// On continue toutefois d'achever discrètement l'enregistrement employé
// (resumeEmployeeLogin) quand l'occasion se présente : c'est ce qui permet à
// un employé de récupérer ses réglages propres (code PIN, permissions
// individuelles) une fois les politiques RLS employé activées côté serveur —
// un effet utile, distinct du blocage, qu'on ne veut pas perdre. Toute erreur
// ici (réseau, registre absent, refus serveur) est avalée sans jamais
// remonter : ce contrôle ne doit plus jamais empêcher une synchronisation.
async function _checkSyncAccess(sb) {
  try {
    const status = await terminalStatus(sb);
    if (status.enforced && status.employeeLogin && !status.registered) {
      const user = AppState.currentUser;
      if (user && deferredEmployee?.user === user) await resumeEmployeeLogin(sb, status, deferredEmployee);
    }
  } catch (_) { /* jamais bloquant */ }
}

function _setupRealtime(sbClient) {
  // Gardes strictes : ne pas reconnecter si déjà connecté, hors-ligne, ou en cooldown
  if (_realtimeSubscription || !navigator.onLine || _realtimeCooldown || (window.NM && !window.NM.isOnline())) return;

  // Cooldown de 30s pour éviter les boucles de reconnexion WebSocket sur réseau instable
  _realtimeCooldown = true;
  setTimeout(() => { _realtimeCooldown = false; }, 30000);

  // Mapping table Supabase → store IndexedDB
  const _tableToStore = { app_users: 'users' };
  const _validStores = new Set([
    'users', 'settings', 'products', 'lots', 'stock', 'movements',
    'suppliers', 'purchaseOrders', 'sales', 'saleItems', 'patients',
    'prescriptions', 'alerts', 'cashRegister', 'auditLog', 'returns', 'invoices', 'shifts',
    'prep_transfers', 'inventories', 'inventoryAdjustments'
  ]);

  _realtimeSubscription = sbClient.channel('flash-sync-channel')
    .on('postgres_changes', { event: '*', schema: 'public' }, async (payload) => {
      const tableName = payload.table;
      const storeName = _tableToStore[tableName] || tableName;
      const eventType = payload.eventType;

      if (!_validStores.has(storeName) || _restoreInProgress) return;
      if (storeName === 'settings' && ['supabase_url', 'supabase_key'].includes(payload.new?.key || payload.old?.key)) return;
      if (storeName === 'users') invalidateLoginBackup();
      try {
        // Anti-écho : ignorer les changements qu'on a nous-même envoyés
        const _itemId = (payload.new?.id || payload.old?.id || payload.new?.key);
        if (StockSync.protects(storeName)) {
          if (eventType === 'DELETE') { StockSync.warn(storeName, _itemId); return; }
          if (payload.new && await StockSync.merge(storeName, [payload.new])) _notifyUIChange(storeName);
          return;
        }
        if (_wasRecentlySynced(storeName, _itemId)) return;

        if (eventType === 'DELETE' && payload.old?.id) {
          // Suppression confirmée côté serveur : appliquer localement en tant
          // qu'opération système (pas de nouvelle tombstone) et lever le
          // verrou anti-résurrection puisque la suppression distante est actée.
          const _prevSysOp = _isSystemOp;
          _isSystemOp = true;
          try { await dbDelete(storeName, payload.old.id); }
          finally { _isSystemOp = _prevSysOp; }
          _clearPendingDelete(storeName, payload.old.id);
          _notifyUIChange(storeName);
        } else if ((eventType === 'INSERT' || eventType === 'UPDATE') && payload.new) {
          const item = { ...payload.new, _synced: true, _updatedAt: Date.now() };

          // Ne jamais ressusciter un enregistrement supprimé localement dont
          // la suppression distante n'est pas encore confirmée.
          const _itemKeyField = storeName === 'settings' ? 'key' : 'id';
          if (_isPendingDelete(storeName, item[_itemKeyField])) return;

          const mustBeString = ['username', 'password', 'code', 'lotNumber', 'phone', 'dnpm',
            'pharmacy_phone', 'pharmacy_dnpm', 'pharmacy_name', 'key', 'value'];
          for (const key of Object.keys(item)) {
            if (mustBeString.includes(key) || (storeName === 'settings' && key === 'value')) {
              if (item[key] !== undefined && item[key] !== null) {
                item[key] = String(item[key]);
              }
            }
          }

          if (storeName === 'settings' && item.status === 'DELETED') {
            await dbDelete(storeName, item.id);
          } else {
            // Même garde que writeBatchToIDB (pull) : un évènement realtime
            // peut arriver alors qu'une modification locale de ce même
            // enregistrement est encore en attente de push (_synced:false —
            // ex. dette qu'on vient de régler, stock qu'on vient de
            // réceptionner). Sans cette vérification, _dbPutRaw écrivait
            // l'évènement realtime sans condition et pouvait faire régresser
            // IndexedDB lui-même (pas seulement le cache) vers une valeur
            // plus ancienne pendant la petite fenêtre avant que le push
            // local n'aboutisse.
            let _skipRealtimeWrite = false;
            try {
              const _existingLocal = await dbGet(storeName, item[_itemKeyField]);
              if (_existingLocal && _existingLocal._synced === false) _skipRealtimeWrite = true;
            } catch (e) { /* lecture impossible : on applique comme avant (comportement historique) */ }

            if (!_skipRealtimeWrite) {
              await _dbPutRaw(storeName, item);
              _updateCacheInPlace(storeName, [item]);
            }
          }
          _notifyUIChange(storeName);
        }
      } catch (err) {
        // Silencieux — le pull rattrapera
      }
    })
    .subscribe((status, err) => {
      if (status === 'SUBSCRIBED') {
        _logOnce('log', '[Flash] Connecté au temps réel Supabase');
        _reconnectAttempts = 0; // Reset le backoff sur succès
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        try { sbClient.removeChannel(_realtimeSubscription).catch(() => { }); } catch (e) { }
        _realtimeSubscription = null;
        // Ne PAS retenter immédiatement — le backoff gère ça
      }
    });
}

// ═══════════════════════════════════════════════════════════════════
// BROADCAST CHANNEL — Notification instantanée entre appareils
// Contrairement à postgres_changes (qui requiert la publication Realtime),
// le Broadcast fonctionne SANS configuration Supabase.
// Flux : Appareil A push → broadcast "j'ai pushé" → Appareil B pull immédiat
// ═══════════════════════════════════════════════════════════════════
function _setupBroadcast(sbClient) {
  if (_broadcastChannel || !navigator.onLine || (window.NM && !window.NM.isOnline())) return;

  try {
    _broadcastChannel = sbClient.channel('ordivex-live-sync', {
      config: { broadcast: { self: false } }
    })
      .on('broadcast', { event: 'sync_push' }, (msg) => {
        var payload = msg.payload || {};

        // Guard : ignorer notre propre appareil (double sécurité)
        if (payload.deviceId === AppState.deviceId) return;

        _logOnce('log', '[LiveSync] \u{1F4E1} Signal de ' + (payload.deviceName || 'appareil') + ' (' + (payload.count || '?') + ' éléments) — pull immédiat...');

        // Debounce : si plusieurs broadcasts arrivent en rafale, un seul pull
        if (_broadcastPullTimer) clearTimeout(_broadcastPullTimer);
        _broadcastPullTimer = setTimeout(async () => {
          _broadcastPullTimer = null;
          if (!navigator.onLine) return;
          try {
            await pullFromSupabase(false);
          } catch (e) { /* silencieux */ }
        }, 300);
      })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          _logOnce('log', '[LiveSync] \u2705 Canal broadcast connecté — sync instantanée active');
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          try { sbClient.removeChannel(_broadcastChannel).catch(() => { }); } catch (e) { }
          _broadcastChannel = null;
        }
      });
  } catch (e) {
    _broadcastChannel = null;
  }
}

function checkSettingWrite(name, key) {
  if (name === 'settings' && (key === 'supabase_url' || key === 'supabase_key')) {
    throw new Error('Enregistrez ensemble l’adresse et la clé dans la configuration Cloud.');
  }
}

// L'identité de la pharmacie et le stock sont verrouillés ensemble. Un autre
// onglet ne peut ni intercaler une vente locale ni remplacer le projet vérifié.
async function configureSupabase(url, key) {
  const target = String(url || '').trim().replace(/\/+$/, '');
  const apiKey = String(key || '').trim();
  if (!target || !apiKey) throw new Error('Adresse et clé publique du serveur requises.');
  let parsed;
  try { parsed = new URL(target); } catch (_) {}
  if (!parsed || !['https:', 'http:'].includes(parsed.protocol) || parsed.username ||
      parsed.password || parsed.search || parsed.hash) throw new Error('Adresse du serveur invalide.');
  const database = db || await initDB();
  const stores = ['products','stock','lots','movements','sales','saleItems','returns',
    'invoices','purchaseOrders','patients','prescriptions','syncQueue'];
  const changed = await new Promise((resolve, reject) => {
    const tx = database.transaction(['settings', ...stores], 'readwrite', { durability: 'strict' });
    const settings = tx.objectStore('settings');
    const address = settings.get('supabase_url');
    const savedKey = settings.get('supabase_key');
    let error, written = false;
    tx.onabort = () => reject(error || tx.error || new Error('Configuration locale non enregistrée.'));
    tx.oncomplete = () => resolve(written);
    function refuse(message) {
      error = new Error(message + ' Utilisez un profil de navigateur distinct. Les données locales sont conservées.');
      tx.abort();
    }
    function save() {
      settings.put({key:'supabase_url', value:target, _synced:true});
      settings.put({key:'supabase_key', value:apiKey, _synced:true});
      written = true;
    }
    savedKey.onsuccess = () => {
      const previous = String(address.result?.value || '').trim().replace(/\/+$/, '');
      if (previous) {
        if (previous !== target) return refuse('Ce profil contient une autre pharmacie.');
        if (savedKey.result?.value !== apiKey) save();
        return;
      }
      // Une ancienne base sans adresse n'a aucune preuve de rattachement,
      // y compris si la file d'opérations est vide. Lire uniquement les clés.
      const metier = stores.filter(name => name !== 'syncQueue');
      let remaining = metier.length + 1;
      const termine = () => { if (--remaining === 0) save(); };
      for (const name of metier) {
        const first = tx.objectStore(name).openKeyCursor();
        first.onsuccess = () => {
          if (first.result) return refuse('Cette caisse contient déjà des données locales sans projet associé.');
          termine();
        };
      }
      // La file d'attente demande un examen ligne par ligne : la simple
      // ouverture de l'application y dépose des marqueurs « SYNC_STORE »
      // (voir network-manager), créés par l'enregistrement des réglages par
      // défaut. Ils ne portent aucune donnée de pharmacie et sont recréés à
      // chaque démarrage. Les compter revenait à refuser tout lien de
      // configuration dès lors que l'application avait été ouverte une fois
      // avant de le coller — ce qui empêchait l'installation sur un appareil
      // pourtant neuf. Seul le vrai travail en attente doit bloquer : une
      // opération de stock ou une suppression, qui elles appartiennent
      // réellement à une pharmacie.
      const file = tx.objectStore('syncQueue').openCursor();
      file.onsuccess = () => {
        const curseur = file.result;
        if (!curseur) return termine();
        if (curseur.value?.type !== 'SYNC_STORE') {
          return refuse('Cette caisse a des opérations en attente d’envoi vers une autre pharmacie.');
        }
        curseur.continue();
      };
    };
  });
  if (changed) {
    _invalidateCache('settings');
    localStorage.removeItem('pharma_last_pull_ts');
    resetSupabaseClient();
    _supabaseInstance = null;
    _lastSessionCheck = 0;
  }
}

async function initDB() {
  // --- Magic Link Auto-Config ---
  const urlParams = new URLSearchParams(window.location.search);

  // Un lien conservé dans les favoris ne doit jamais effacer le stock local.
  if (urlParams.get('reset') === 'true') {
    throw new Error('Réinitialisation par lien désactivée. Ouvrez l’application sans le paramètre reset.');
  }

  const sbUrl = urlParams.get('sb_url');
  const sbKey = urlParams.get('sb_key');

  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    // ── Blocage multi-onglets (Lot 2 hardening — F29) ──
    // Se déclenche quand un AUTRE onglet a encore une connexion ouverte sur
    // une version antérieure du schéma pendant qu'on tente une migration
    // (onupgradeneeded) ici. Sans ce gestionnaire, la promesse ne se résout
    // ni ne rejette jamais tant que l'autre onglet n'est pas fermé — écran
    // de chargement figé, sans aucune explication. On ne recharge JAMAIS
    // automatiquement (donnée en cours d'écriture possible dans l'autre
    // onglet) : on informe et on laisse l'utilisateur agir.
    let _blockedTimeoutId = null;
    request.onblocked = () => {
      console.warn('[DB] Ouverture IndexedDB bloquée — un autre onglet OrdiveX a une connexion ouverte sur une version antérieure.');
      _showIDBBlockedBanner(false);
      if (!_blockedTimeoutId) {
        _blockedTimeoutId = setTimeout(() => {
          console.warn('[DB] Blocage IndexedDB toujours actif après 10s.');
          _showIDBBlockedBanner(true);
        }, 10000);
      }
    };

    request.onsuccess = async () => {
      if (_blockedTimeoutId) { clearTimeout(_blockedTimeoutId); _blockedTimeoutId = null; }
      _hideIDBBlockedBanner();
      db = request.result;

      // If URL params are present, update settings automatically
      if (sbUrl && sbKey) {

        try {
          await configureSupabase(sbUrl, sbKey);
          window.history.replaceState({}, document.title, window.location.pathname);
        } catch (e) {
          db.close();
          db = null;
          reject(e);
          return;
        }
      }
      try {
        await migrateInsurances();
      } catch (err) {
        console.error('[DB] Migration assurances échouée:', err);
      }
      try {
        await _loadPendingDeletes();
      } catch (err) {
        console.error('[DB] Chargement des tombstones de suppression échoué:', err);
      }
      // Hook onclose : si le SW force la fermeture (cache update), réinitialiser db
      db.onclose = () => {
        console.log('[DB] Connexion IDB fermée (mise à jour SW) — réinitialisation au prochain accès.');
        db = null;
      };
      db.onversionchange = () => {
        db.close();
        db = null;
        console.log('[DB] Nouvelle version IDB détectée — connexion fermée proprement.');
      };
      resolve(db);
    };

    request.onerror = () => reject(request.error);

    request.onupgradeneeded = (event) => {
      const database = event.target.result;

      // Products store
      if (!database.objectStoreNames.contains('products')) {
        const ps = database.createObjectStore('products', { keyPath: 'id', autoIncrement: true });
        ps.createIndex('code', 'code', { unique: true });
        ps.createIndex('name', 'name');
        ps.createIndex('dci', 'dci');
        ps.createIndex('category', 'category');
        ps.createIndex('requiresPrescription', 'requiresPrescription');
        ps.createIndex('status', 'status');
      }

      // Lots store
      if (!database.objectStoreNames.contains('lots')) {
        const ls = database.createObjectStore('lots', { keyPath: 'id', autoIncrement: true });
        ls.createIndex('productId', 'productId');
        ls.createIndex('lotNumber', 'lotNumber');
        ls.createIndex('expiryDate', 'expiryDate');
        ls.createIndex('status', 'status');
      }

      // Stock store
      if (!database.objectStoreNames.contains('stock')) {
        const ss = database.createObjectStore('stock', { keyPath: 'id', autoIncrement: true });
        ss.createIndex('productId', 'productId', { unique: true });
        ss.createIndex('quantity', 'quantity');
      }

      // Movements store
      if (!database.objectStoreNames.contains('movements')) {
        const ms = database.createObjectStore('movements', { keyPath: 'id', autoIncrement: true });
        ms.createIndex('productId', 'productId');
        ms.createIndex('type', 'type');
        ms.createIndex('date', 'date');
        ms.createIndex('userId', 'userId');
      }

      // Suppliers store
      if (!database.objectStoreNames.contains('suppliers')) {
        const sus = database.createObjectStore('suppliers', { keyPath: 'id', autoIncrement: true });
        sus.createIndex('name', 'name');
        sus.createIndex('status', 'status');
      }

      // Purchase orders
      if (!database.objectStoreNames.contains('purchaseOrders')) {
        const pos = database.createObjectStore('purchaseOrders', { keyPath: 'id', autoIncrement: true });
        pos.createIndex('supplierId', 'supplierId');
        pos.createIndex('status', 'status');
        pos.createIndex('date', 'date');
      }

      // Sales store
      if (!database.objectStoreNames.contains('sales')) {
        const sal = database.createObjectStore('sales', { keyPath: 'id', autoIncrement: true });
        sal.createIndex('date', 'date');
        sal.createIndex('patientId', 'patientId');
        sal.createIndex('userId', 'userId');
        sal.createIndex('paymentMethod', 'paymentMethod');
      }

      // Sale items
      if (!database.objectStoreNames.contains('saleItems')) {
        const si = database.createObjectStore('saleItems', { keyPath: 'id', autoIncrement: true });
        si.createIndex('saleId', 'saleId');
        si.createIndex('productId', 'productId');
        si.createIndex('lotId', 'lotId');
      }

      // Prescriptions
      if (!database.objectStoreNames.contains('prescriptions')) {
        const prx = database.createObjectStore('prescriptions', { keyPath: 'id', autoIncrement: true });
        prx.createIndex('patientId', 'patientId');
        prx.createIndex('date', 'date');
        prx.createIndex('status', 'status');
      }

      // Patients
      if (!database.objectStoreNames.contains('patients')) {
        const pat = database.createObjectStore('patients', { keyPath: 'id', autoIncrement: true });
        pat.createIndex('name', 'name');
        pat.createIndex('phone', 'phone');
      }

      // Users
      if (!database.objectStoreNames.contains('users')) {
        const us = database.createObjectStore('users', { keyPath: 'id', autoIncrement: true });
        us.createIndex('username', 'username', { unique: true });
        us.createIndex('role', 'role');
      }

      // Sessions
      if (!database.objectStoreNames.contains('sessions')) {
        database.createObjectStore('sessions', { keyPath: 'id' });
      }

      // Alerts
      if (!database.objectStoreNames.contains('alerts')) {
        const als = database.createObjectStore('alerts', { keyPath: 'id', autoIncrement: true });
        als.createIndex('type', 'type');
        als.createIndex('status', 'status');
        als.createIndex('date', 'date');
      }

      // File de préparation → caisse (transferts de vente entre préparateur et caissier)
      if (!database.objectStoreNames.contains('prep_transfers')) {
        const pt = database.createObjectStore('prep_transfers', { keyPath: 'id', autoIncrement: true });
        pt.createIndex('status', 'status');
        pt.createIndex('createdAt', 'createdAt');
      }

      // Sync queue — cle string generee par OperationQueue
      if (!database.objectStoreNames.contains('syncQueue')) {
        const sq = database.createObjectStore('syncQueue', { keyPath: 'id' });
        sq.createIndex('status', 'status');
        sq.createIndex('createdAt', 'createdAt');
      }

      // Audit log
      if (!database.objectStoreNames.contains('auditLog')) {
        const al = database.createObjectStore('auditLog', { keyPath: 'id', autoIncrement: true });
        al.createIndex('userId', 'userId');
        al.createIndex('action', 'action');
        al.createIndex('timestamp', 'timestamp');
      }

      // Settings
      if (!database.objectStoreNames.contains('settings')) {
        database.createObjectStore('settings', { keyPath: 'key' });
      }

      // Cash register
      if (!database.objectStoreNames.contains('cashRegister')) {
        const cr = database.createObjectStore('cashRegister', { keyPath: 'id', autoIncrement: true });
        cr.createIndex('date', 'date');
        cr.createIndex('type', 'type');
      }

      // Returns (retours médicaments) — v2
      if (!database.objectStoreNames.contains('returns')) {
        const ret = database.createObjectStore('returns', { keyPath: 'id', autoIncrement: true });
        ret.createIndex('saleId', 'saleId');
        ret.createIndex('date', 'date');
        ret.createIndex('status', 'status');
        ret.createIndex('userId', 'userId');
        ret.createIndex('patientId', 'patientId');
      }

      // Invoices
      if (!database.objectStoreNames.contains('invoices')) {
        const inv = database.createObjectStore('invoices', { keyPath: 'id', autoIncrement: true });
        inv.createIndex('invoiceNumber', 'invoiceNumber');
        inv.createIndex('supplierId', 'supplierId');
        inv.createIndex('date', 'date');
        inv.createIndex('status', 'status');
      }

      // Shifts — Gestion des équipes Matin/Soir (v9.5.0)
      if (!database.objectStoreNames.contains('shifts')) {
        const sh = database.createObjectStore('shifts', { keyPath: 'id' });
        sh.createIndex('status', 'status');
        sh.createIndex('date', 'date');
        sh.createIndex('managerId', 'managerId');
        sh.createIndex('type', 'type');
      }

      // Inventories — Redesign
      if (!database.objectStoreNames.contains('inventories')) {
        const invStore = database.createObjectStore('inventories', { keyPath: 'id', autoIncrement: true });
        invStore.createIndex('date', 'date');
        invStore.createIndex('userId', 'userId');
      }

      // Inventory Adjustments — Redesign
      if (!database.objectStoreNames.contains('inventoryAdjustments')) {
        const adjStore = database.createObjectStore('inventoryAdjustments', { keyPath: 'id', autoIncrement: true });
        adjStore.createIndex('date', 'date');
        adjStore.createIndex('userId', 'userId');
        adjStore.createIndex('productId', 'productId');
        adjStore.createIndex('inventoryId', 'inventoryId');
      }

      // Stock Value Snapshots — Historique de la valeur du stock (v9.13)
      // Un instantané par jour (capturé automatiquement, cf alerts-engine.js),
      // pour que le pharmacien puisse suivre l'évolution de la valeur de son
      // stock au fil du temps.
      if (!database.objectStoreNames.contains('stockValueSnapshots')) {
        const svs = database.createObjectStore('stockValueSnapshots', { keyPath: 'id', autoIncrement: true });
        svs.createIndex('date', 'date', { unique: true });
      }

      // ── RH v6 ─────────────────────────────────────────────────────
      if (!database.objectStoreNames.contains('employees')) {
        const emp = database.createObjectStore('employees', { keyPath: 'id', autoIncrement: true });
        emp.createIndex('status', 'status');
        emp.createIndex('department', 'department');
      }
      if (!database.objectStoreNames.contains('hr_payroll')) {
        const pay = database.createObjectStore('hr_payroll', { keyPath: 'id', autoIncrement: true });
        pay.createIndex('employeeId', 'employeeId');
        pay.createIndex('period', 'period'); // 'YYYY-MM'
        pay.createIndex('status', 'status');
      }
      if (!database.objectStoreNames.contains('hr_advances')) {
        const adv = database.createObjectStore('hr_advances', { keyPath: 'id', autoIncrement: true });
        adv.createIndex('employeeId', 'employeeId');
        adv.createIndex('status', 'status');
      }
      if (!database.objectStoreNames.contains('hr_leaves')) {
        const lv = database.createObjectStore('hr_leaves', { keyPath: 'id', autoIncrement: true });
        lv.createIndex('employeeId', 'employeeId');
        lv.createIndex('status', 'status');
        lv.createIndex('type', 'type');
      }
      if (!database.objectStoreNames.contains('hr_attendance')) {
        const att = database.createObjectStore('hr_attendance', { keyPath: 'id', autoIncrement: true });
        att.createIndex('employeeId', 'employeeId');
        att.createIndex('date', 'date');
      }
      if (!database.objectStoreNames.contains('insurances')) {
        const ins = database.createObjectStore('insurances', { keyPath: 'id', autoIncrement: true });
        ins.createIndex('name', 'name');
        ins.createIndex('code', 'code', { unique: true });
        ins.createIndex('status', 'status');
      }
      if (!database.objectStoreNames.contains('insurancePayments')) {
        const ip = database.createObjectStore('insurancePayments', { keyPath: 'id', autoIncrement: true });
        ip.createIndex('insuranceId', 'insuranceId');
        ip.createIndex('date', 'date');
      }
    };
  });
}

async function migrateInsurances() {
  if (localStorage.getItem('pharma_insurance_migrated') === 'true') {
    return; // Déjà fait
  }

  const prevSystemOp = _isSystemOp;
  _isSystemOp = true;

  try {
    const insurances = await dbGetAll('insurances');
    if (insurances && insurances.length > 0) {
      localStorage.setItem('pharma_insurance_migrated', 'true');
      return; // Déjà initialisé
    }

    console.log('[DB-Migration] Initialisation de la table des assurances...');
    
    // Extraire les noms uniques des assurances
    const patients = await dbGetAll('patients') || [];
    const sales = await dbGetAll('sales') || [];

    const namesSet = new Set();
    patients.forEach(p => {
      if (p.assurances && Array.isArray(p.assurances)) {
        p.assurances.forEach(a => {
          if (a.name && a.name.trim()) namesSet.add(a.name.trim());
        });
      }
    });

    sales.forEach(s => {
      if (s.assuranceName && s.assuranceName.trim()) {
        namesSet.add(s.assuranceName.trim());
      }
      if (s.insuranceDetails && Array.isArray(s.insuranceDetails)) {
        s.insuranceDetails.forEach(d => {
          if (d.name && d.name.trim()) namesSet.add(d.name.trim());
        });
      }
    });

    const uniqueNames = Array.from(namesSet);
    if (uniqueNames.length === 0) {
      console.log('[DB-Migration] Aucune assurance historique à migrer.');
      localStorage.setItem('pharma_insurance_migrated', 'true');
      return;
    }

    console.log(`[DB-Migration] ${uniqueNames.length} assurances uniques identifiées pour migration.`);

    // Créer les entités d'assurance
    const createdInsurances = [];
    for (const name of uniqueNames) {
      const insuranceId = Date.now() + Math.floor(Math.random() * 100000);
      const newInsurance = {
        id: insuranceId,
        name: name,
        code: name.substring(0, 3).toUpperCase() + Math.floor(Math.random() * 100),
        status: 'active',
        coveragePercent: 70, // Par défaut
        paymentMode: 'invoice',
        createdAt: Date.now(),
        updatedAt: Date.now()
      };
      await dbAdd('insurances', newInsurance);
      createdInsurances.push(newInsurance);
      await new Promise(resolve => setTimeout(resolve, 2)); // Éviter les collisions d'ID
    }

    // Mettre à jour les patients pour lier leurs assurances
    for (const p of patients) {
      if (p.assurances && Array.isArray(p.assurances)) {
        let changed = false;
        p.assurances.forEach(a => {
          const matched = createdInsurances.find(ins => ins.name.toLowerCase() === a.name.trim().toLowerCase());
          if (matched) {
            a.insuranceId = matched.id;
            changed = true;
          }
        });
        if (changed) {
          await dbPut('patients', p);
        }
      }
    }

    // Mettre à jour les ventes pour lier les assurances
    for (const s of sales) {
      let changed = false;
      if (s.assuranceName) {
        const matched = createdInsurances.find(ins => ins.name.toLowerCase() === s.assuranceName.trim().toLowerCase());
        if (matched) {
          s.insuranceId = matched.id;
          changed = true;
        }
      }
      if (s.insuranceDetails && Array.isArray(s.insuranceDetails)) {
        s.insuranceDetails.forEach(d => {
          const matched = createdInsurances.find(ins => ins.name.toLowerCase() === d.name.trim().toLowerCase());
          if (matched) {
            d.insuranceId = matched.id;
            changed = true;
          }
        });
      }
      // Initialiser insurancePaidAmount
      if (s.paymentMethod === 'assurance') {
        if (s.insurancePaidAmount === undefined) {
          s.insurancePaidAmount = (s.status === 'paid' || s.status === 'completed') ? (s.assuranceAmount || s.total) : 0;
          changed = true;
        }
      }
      if (changed) {
        await dbPut('sales', s);
      }
    }

    console.log('[DB-Migration] Migration des assurances terminée avec succès. Nombre d\'assurances créées :', createdInsurances.length);
    localStorage.setItem('pharma_insurance_migrated', 'true');
  } catch (err) {
    console.error('[DB-Migration] Erreur fatale durant la migration des assurances:', err);
  } finally {
    _isSystemOp = prevSystemOp;
  }
}


// Sync debounce & guard
let _syncTimer = null;
let _syncInProgress = false;
let _syncNeededAfter = false;
let _restoreInProgress = false;

function _scheduleSyncToSupabase() {
  if (!navigator.onLine || _restoreInProgress || AppState._confirmedOffline) return;
  if (_syncTimer) clearTimeout(_syncTimer);
  _syncTimer = setTimeout(() => {
    _syncTimer = null;
    if (!navigator.onLine || AppState._confirmedOffline) return;
    if (_syncInProgress) {
      _syncNeededAfter = true;
      return;
    }
    syncToSupabase().catch(() => { });
  }, 2000);
}

// Flush de secours en arrière-plan (surtout pour mobile lors de la fermeture/veille de l'écran)
function _flushSyncOnBackground() {
  if (navigator.onLine && !AppState._confirmedOffline) {
    if (_syncTimer) {
      clearTimeout(_syncTimer);
      _syncTimer = null;
      syncToSupabase().catch(() => {});
    }
  }
}
window.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    _flushSyncOnBackground();
  }
});
window.addEventListener('pagehide', _flushSyncOnBackground);

// Internal put that does NOT reset _synced and does NOT trigger sync
// Used exclusively by syncToSupabase to mark items as synced
function _dbPutRaw(storeName, data) {
  return new Promise((resolve, reject) => {
    // Fiabilisation (signalé par l'utilisateur) : durability 'strict' force le
    // navigateur à attendre que l'écriture soit réellement descendue sur le
    // disque avant de considérer la transaction commitée (au lieu du défaut
    // 'relaxed', qui peut la laisser en cache quelques instants pour la
    // performance) — réduit la fenêtre où une coupure de courant brutale peut
    // corrompre IndexedDB. Sans effet sur les navigateurs qui ne reconnaissent
    // pas encore cette option (ignorée silencieusement, aucune erreur).
    const tx = db.transaction(storeName, 'readwrite', { durability: 'strict' });
    const store = tx.objectStore(storeName);
    const req = store.put(data);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// Generic CRUD operations
// ── Cache mémoire pour accélérer dbGetAll sur les gros stores ──
const _dbCache = new Map();
const _dbCacheTime = new Map(); // Timestamp du dernier cache
// Sur mobile : ne PAS cacher les gros stores (products, movements, lots) pour éviter l'OOM
const _mobileNoCacheStores = new Set(['products', 'movements', 'lots', 'auditLog', 'saleItems']);
function _invalidateCache(storeName) {
  _dbCache.delete(storeName);
  _dbCacheTime.delete(storeName);
  if (window._invalidateDashCache) window._invalidateDashCache();
  if (window._invalidateMetricsCache) window._invalidateMetricsCache();
}

function invalidateLoginBackup() {
  try { localStorage.removeItem('pharma_users_backup'); } catch (_) { /* stockage indisponible */ }
}

// ── Mise à jour chirurgicale du cache mémoire (sans le vider) ──
// Utilisé par le pull incrémental pour fusionner les nouvelles données
// Le dashboard/POS reste instantané car le cache n'est JAMAIS vidé
//
// Correctif critique — divergence cache/IndexedDB (stock catalogue "figé",
// dettes réglées qui "reviennent") : writeBatchToIDB() (écriture réelle en
// IndexedDB, juste au-dessus) protège déjà un enregistrement local pas
// encore poussé (`_synced === false`) contre un écrasement par une donnée
// pull plus ancienne, et ignore un enregistrement en attente de suppression
// locale (_isPendingDelete). Cette fonction-ci, qui met à jour le CACHE
// MÉMOIRE que dbGetAll() sert en priorité pendant tout le TTL (jusqu'à 10
// min sur PC), n'avait AUCUNE de ces deux protections : un pull incrémental
// pouvait silencieusement écraser dans le cache une modification locale pas
// encore synchronisée (ex. dette qu'on vient de régler, stock qu'on vient
// de réceptionner) par l'ancienne valeur encore présente côté serveur —
// IndexedDB restait correct, mais l'écran (qui lit le cache) montrait la
// valeur périmée pendant toute la durée du TTL, donnant l'impression que le
// montant ne s'incrémente jamais ou que la dette "revient".
function _updateCacheInPlace(storeName, newItems) {
  if (!_dbCache.has(storeName) || !newItems || newItems.length === 0) return;
  const cached = _dbCache.get(storeName);
  const keyField = storeName === 'settings' ? 'key' : 'id';
  // Index pour lookup rapide O(1)
  const idxMap = new Map();
  cached.forEach((item, i) => { if (item[keyField] != null) idxMap.set(item[keyField], i); });
  for (const item of newItems) {
    const k = item[keyField];
    if (storeName === 'settings' && ['supabase_url', 'supabase_key'].includes(k)) continue;
    if (k != null && _isPendingDelete(storeName, k)) continue; // même garde que writeBatchToIDB
    if (k != null && idxMap.has(k)) {
      const existing = cached[idxMap.get(k)];
      // Même garde que writeBatchToIDB : ne jamais faire régresser le cache
      // avec une donnée pull qui prédate une modification locale pas
      // encore poussée.
      if (existing && existing._synced === false) continue;
      cached[idxMap.get(k)] = item; // Mise à jour en place
    } else {
      cached.push(item); // Nouvel élément
    }
  }
  _dbCacheTime.set(storeName, Date.now()); // Rafraîchir le TTL
  if (window._invalidateDashCache) window._invalidateDashCache();
  if (window._invalidateMetricsCache) window._invalidateMetricsCache();
}

const _isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
const _cacheMaxItems = _isMobile ? 50000 : 500000; // Mobile: 50k (petits stores), PC: 500k
const _cacheTTL = _isMobile ? 120000 : 600000; // Mobile: 2 min, PC: 10 min


// ═══════════════════════════════════════════════════════════════════════════════
//  GARDES DE PERMISSIONS — Bloque les écritures non autorisées en IndexedDB
// ═══════════════════════════════════════════════════════════════════════════════
let _isSystemOp = false; // Drapeau pour les opérations système (sync, seed, dedup)

const _DB_WRITE_GUARDS = {
  // store → { add: perm, put: perm, delete: perm }
  // IMPORTANT: les clés DOIVENT correspondre exactement aux clés de Auth.ALL_PERMISSIONS (auth.js)
  // Si la valeur est un tableau, l'utilisateur doit avoir AU MOINS UNE des permissions listées
  products:        { add: 'products_create',      put: 'products_edit',         delete: 'products_delete' },
  lots:            { add: 'stock_adjust',          put: ['stock_adjust', 'pos_sales_create'], delete: 'stock_adjust' },
  stock:           { add: 'stock_adjust',          put: ['stock_adjust', 'pos_sales_create'], delete: 'stock_adjust' },
  sales:           { add: 'pos_sales_create',      put: 'pos_sales_create',      delete: 'pos_sales_create' },
  saleItems:       { add: 'pos_sales_create',      put: 'pos_sales_create',      delete: 'pos_sales_create' },
  purchaseOrders:  { add: 'po_create',             put: 'po_create',             delete: 'po_delete' },
  suppliers:       { add: 'suppliers_create',      put: 'suppliers_edit',        delete: 'suppliers_delete' },
  patients:        { add: 'patients_create',       put: ['patients_edit', 'pos_sales_create'], delete: 'patients_delete' },
  insurances:      { add: 'claims_view',           put: 'claims_view',           delete: 'claims_view' },
  users:           { add: 'settings_users',        put: 'settings_users',        delete: 'settings_users' },
  inventories:     { add: 'inventory_create',      put: 'inventory_edit',        delete: 'inventory_delete' },
};

function _checkWritePermission(storeName, op, userWrite = false) {
  if (_isSystemOp && !userWrite) return;
  const guard = _DB_WRITE_GUARDS[storeName];
  if (!guard) return; // Pas de garde sur ce store
  const requiredPerm = guard[op];
  if (!requiredPerm) return;
  // Vérifier si Auth est disponible et si l'utilisateur a la permission
  if (typeof Auth !== 'undefined' && typeof Auth.can === 'function') {
    // Support des permissions alternatives (tableau = OR logic)
    const perms = Array.isArray(requiredPerm) ? requiredPerm : [requiredPerm];
    const hasAny = perms.some(p => Auth.can(p));
    if (!hasAny) {
      const msg = `Cette action nécessite une autorisation que votre profil ne possède pas actuellement.`;
      console.warn(`[DB Guard] Écriture bloquée sur ${storeName} (${op}) — permission requise : ${perms.join(' ou ')}`);
      if (typeof UI !== 'undefined' && UI.toast) {
        UI.toast(msg, 'warning', 3000);
      }
      throw new Error(msg);
    }
  }
}

async function dbAdd(storeName, data) {
  if (!db) await initDB();
  checkSettingWrite(storeName, data.key);
  if (storeName === 'products') {
    const product = { ...data, id: data.id ?? StockLedger.id() };
    await StockLedger.commit([product.id], ctx => ctx.add('products', product));
    return product.id;
  }
  if (['stock', 'lots', 'movements'].includes(storeName)) throw new Error('Utilisez une transaction de stock.');
  _checkWritePermission(storeName, 'add');

  // ── Identifiant résistant aux collisions entre appareils ──────────────
  // Sans cela, l'id vient du compteur autoIncrement d'IndexedDB, qui est
  // PROPRE À CHAQUE APPAREIL : deux caisses hors-ligne créant chacune un
  // mouvement de caisse obtiennent le même id, et l'envoi par
  // upsert(onConflict:'id') fait que l'une écrase l'autre côté serveur, sans
  // erreur ni trace. Concerne cashRegister, patients, prescriptions,
  // insurancePayments, purchaseOrders, prep_transfers, alerts…
  // (products/lots/stock/movements passent par StockLedger.id(), déjà tiré au
  // hasard sur 51 bits ; sales et invoices appelaient déjà le générateur.)
  // Les anciennes lignes gardent leurs petits identifiants séquentiels et ne
  // peuvent pas entrer en collision avec ceux-ci, bien plus grands — c'est la
  // garantie d'ID_EPOCH_FLOOR.
  if (data.id == null && !_LOCAL_KEY_STORES.includes(storeName)) {
    data = { ...data, id: await _generateSyncSafeId() };
  }

  if (storeName === 'users') invalidateLoginBackup();
  _invalidateCache(storeName);
  return new Promise((resolve, reject) => {
    try {
      // Fiabilisation (signalé par l'utilisateur) : durability 'strict' force le
    // navigateur à attendre que l'écriture soit réellement descendue sur le
    // disque avant de considérer la transaction commitée (au lieu du défaut
    // 'relaxed', qui peut la laisser en cache quelques instants pour la
    // performance) — réduit la fenêtre où une coupure de courant brutale peut
    // corrompre IndexedDB. Sans effet sur les navigateurs qui ne reconnaissent
    // pas encore cette option (ignorée silencieusement, aucune erreur).
    const tx = db.transaction(storeName, 'readwrite', { durability: 'strict' });
      const store = tx.objectStore(storeName);
      const req = store.add({ ...data, _createdAt: Date.now(), _updatedAt: Date.now(), _synced: false });
      req.onsuccess = () => {
        const resultId = req.result;
        resolve(resultId);
        if (window.NM && typeof window.NM.notifyMutation === 'function') {
          window.NM.notifyMutation(storeName);
        } else if (navigator.onLine) {
          _scheduleSyncToSupabase();
        }
        _notifyUIChange(storeName);
      };
      req.onerror = () => reject(_idbWriteError(storeName, 'add', req.error));
      tx.onerror = () => reject(_idbWriteError(storeName, 'add(transaction)', tx.error));
    } catch (e) {
      reject(_idbWriteError(storeName, 'add(exception)', e));
    }
  });
}

async function dbPut(storeName, data) {
  if (!db) await initDB();
  checkSettingWrite(storeName, data.key);
  if (storeName === 'products') {
    await StockLedger.commit([data.id], ctx => ctx.put('products', data));
    return data.id;
  }
  if (storeName === 'lots') {
    await StockLedger.commit([data.productId], ctx => {
      const lot = ctx.lots(data.productId).find(l => l.id === data.id);
      if (!lot || lot.quantity !== data.quantity || StockLedger.version(lot) !== StockLedger.version(data)) throw StockLedger.conflict();
      ctx.saveLot(lot, data);
    });
    return data.id;
  }
  if (storeName === 'stock' || storeName === 'movements') throw new Error('Utilisez une transaction de stock.');
  _checkWritePermission(storeName, 'put');
  if (storeName === 'users') invalidateLoginBackup();
  _invalidateCache(storeName);
  return new Promise((resolve, reject) => {
    try {
      // Fiabilisation (signalé par l'utilisateur) : durability 'strict' force le
    // navigateur à attendre que l'écriture soit réellement descendue sur le
    // disque avant de considérer la transaction commitée (au lieu du défaut
    // 'relaxed', qui peut la laisser en cache quelques instants pour la
    // performance) — réduit la fenêtre où une coupure de courant brutale peut
    // corrompre IndexedDB. Sans effet sur les navigateurs qui ne reconnaissent
    // pas encore cette option (ignorée silencieusement, aucune erreur).
    const tx = db.transaction(storeName, 'readwrite', { durability: 'strict' });
      const store = tx.objectStore(storeName);
      const req = store.put({ ...data, _updatedAt: Date.now(), _synced: false });
      tx.oncomplete = () => {
        _invalidateCache(storeName);
        resolve(req.result);
        if (storeName === 'sessions') return;
        if (window.NM && typeof window.NM.notifyMutation === 'function') {
          window.NM.notifyMutation(storeName);
        } else if (navigator.onLine) {
          _scheduleSyncToSupabase();
        }
        _notifyUIChange(storeName);
      };
      req.onerror = () => reject(_idbWriteError(storeName, 'put', req.error));
      tx.onabort = () => reject(_idbWriteError(storeName, 'put(transaction)', tx.error));
    } catch (e) {
      reject(_idbWriteError(storeName, 'put(exception)', e));
    }
  });
}

async function dbGet(storeName, id) {
  if (!db) await initDB();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.get(id);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { console.error(`[DB] Erreur get ${storeName}/${id}:`, req.error); resolve(null); };
    } catch (e) {
      console.error(`[DB] Exception dans dbGet(${storeName}, ${id}):`, e);
      resolve(null);
    }
  });
}

async function dbGetAll(storeName, indexName, query) {
  if (!db) { console.warn('[DB] Base non initialisée, tentative de reconnexion...'); await initDB(); }
  // Cache mémoire : retourner immédiatement si dispo et pas expiré
  const useCache = !StockSync.protects(storeName) && !['users', 'syncQueue'].includes(storeName);
  if (useCache && !indexName && query === undefined && _dbCache.has(storeName)) {
    const cacheAge = Date.now() - (_dbCacheTime.get(storeName) || 0);
    if (cacheAge < _cacheTTL) {
      return _dbCache.get(storeName);
    }
    _dbCache.delete(storeName); // Expiré, libérer la RAM
    _dbCacheTime.delete(storeName);
  }
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      let req;
      if (indexName && query !== undefined) {
        const index = store.index(indexName);
        req = index.getAll(query);
      } else {
        req = store.getAll();
      }
      req.onsuccess = () => {
        const result = req.result || [];
        // Cache adaptatif : pas les gros stores sur mobile
        const canCache = useCache && !indexName && query === undefined
          && result.length < _cacheMaxItems
          && !(_isMobile && _mobileNoCacheStores.has(storeName));
        if (canCache) {
          _dbCache.set(storeName, result);
          _dbCacheTime.set(storeName, Date.now());
        }
        resolve(result);
      };
      const failed = () => StockSync.protects(storeName) ? reject(tx.error || req.error || new Error('Lecture de stock impossible')) : resolve([]);
      req.onerror = failed;
      tx.onabort = failed;
    } catch (e) {
      if (StockSync.protects(storeName)) reject(e);
      else resolve([]);
    }
  });
}

async function dbGetByKey(storeName, key) {
  const all = await dbGetAll(storeName);
  return all.find(r => r.key === key) || null;
}

/**
 * Chargement paginé par curseur pour les stores très volumineux (audit, mouvements)
 * Retourne les N derniers éléments triés par index décroissant
 */
async function dbGetRecent(storeName, indexName, limit = 200) {
  if (!db) await initDB();
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const source = indexName ? store.index(indexName) : store;
      const results = [];
      const cursorReq = source.openCursor(null, 'prev'); // Du plus récent au plus ancien
      cursorReq.onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor && results.length < limit) {
          results.push(cursor.value);
          cursor.continue();
        } else {
          resolve(results);
        }
      };
      cursorReq.onerror = () => resolve([]);
    } catch (e) {
      console.error(`[DB] Erreur curseur ${storeName}:`, e);
      resolve([]);
    }
  });
}

/**
 * Recherche produits par curseur — ne charge JAMAIS tout en RAM.
 * Parcourt les produits un par un et retourne les max premiers résultats matchant query.
 * Pour mobile POS avec 100k+ produits.
 */
async function dbSearchProducts(query, max = 50) {
  if (!db) await initDB();
  const q = (query || '').toLowerCase().trim();
  return new Promise((resolve) => {
    try {
      const tx = db.transaction('products', 'readonly');
      const store = tx.objectStore('products');
      const results = [];
      const cursorReq = store.openCursor();
      cursorReq.onsuccess = (e) => {
        const cursor = e.target.result;
        if (!cursor || results.length >= max) { resolve(results); return; }
        const p = cursor.value;
        if (p.status === 'inactive') { cursor.continue(); return; }
        if (!q) {
          results.push(p);
        } else {
          const match = (p.name || '').toLowerCase().includes(q)
            || (p.dci || '').toLowerCase().includes(q)
            || (p.code || '').toLowerCase().includes(q)
            || (p.ean || '').toLowerCase().includes(q)
            || (p.cip || '').toLowerCase().includes(q);
          if (match) results.push(p);
        }
        cursor.continue();
      };
      cursorReq.onerror = () => resolve([]);
    } catch (e) {
      resolve([]);
    }
  });
}

/**
 * Compte les produits actifs sans les charger en RAM
 */
async function dbCountProducts() {
  if (!db) await initDB();
  return new Promise((resolve) => {
    try {
      const tx = db.transaction('products', 'readonly');
      const store = tx.objectStore('products');
      const req = store.count();
      req.onsuccess = () => resolve(req.result || 0);
      req.onerror = () => resolve(0);
    } catch (e) { resolve(0); }
  });
}

// ═══════════════════════════════════════════════════════════════════
// TOMBSTONES DE SUPPRESSION — empêche la résurrection d'un enregistrement
// supprimé localement lorsque le prochain pull (ou un événement realtime)
// re-télécharge la version encore présente côté Supabase.
// ═══════════════════════════════════════════════════════════════════
const _SYNCED_STORES = new Set([
  'users', 'settings', 'products', 'lots', 'stock', 'movements', 'suppliers',
  'purchaseOrders', 'sales', 'saleItems', 'patients', 'prescriptions', 'alerts',
  'cashRegister', 'returns', 'invoices', 'shifts', 'prep_transfers',
  'insurances', 'insurancePayments'
]);
// storeName -> Set(id) des enregistrements supprimés localement dont la
// suppression distante n'est pas encore confirmée. Reconstruite au démarrage
// depuis les tombstones 'pending' persistés dans le store syncQueue.
const _pendingDeletes = new Map();
function _addPendingDelete(storeName, id) {
  if (id == null) return;
  if (!_pendingDeletes.has(storeName)) _pendingDeletes.set(storeName, new Set());
  _pendingDeletes.get(storeName).add(id);
}
function _clearPendingDelete(storeName, id) {
  const s = _pendingDeletes.get(storeName);
  if (s) s.delete(id);
}
function _isPendingDelete(storeName, id) {
  const s = _pendingDeletes.get(storeName);
  return !!s && s.has(id);
}

async function _loadPendingDeletes() {
  try {
    const queue = await dbGetAll('syncQueue');
    for (const t of queue) {
      if (t && t.type === 'delete' && t.status === 'pending') {
        _addPendingDelete(t.storeName, t.recordId);
      }
    }
  } catch (e) { /* silencieux */ }
}

async function dbDelete(storeName, id) {
  if (!db) await initDB();
  checkSettingWrite(storeName, id);
  if (StockSync.protects(storeName)) throw new Error('Suppression directe interdite. Utilisez une opération tracée.');
  _checkWritePermission(storeName, 'delete');
  if (storeName === 'users') invalidateLoginBackup();
  _invalidateCache(storeName);
  return new Promise((resolve, reject) => {
    try {
      // Fiabilisation (signalé par l'utilisateur) : durability 'strict' force le
    // navigateur à attendre que l'écriture soit réellement descendue sur le
    // disque avant de considérer la transaction commitée (au lieu du défaut
    // 'relaxed', qui peut la laisser en cache quelques instants pour la
    // performance) — réduit la fenêtre où une coupure de courant brutale peut
    // corrompre IndexedDB. Sans effet sur les navigateurs qui ne reconnaissent
    // pas encore cette option (ignorée silencieusement, aucune erreur).
    const tx = db.transaction(storeName, 'readwrite', { durability: 'strict' });
      const store = tx.objectStore(storeName);
      const req = store.delete(id);
      req.onsuccess = () => {
        // Enregistrer une tombstone pour propager la suppression vers Supabase
        // et bloquer toute résurrection par pull/realtime tant qu'elle n'est
        // pas confirmée distante. On saute cette étape pour les suppressions
        // système (ex: écho d'un DELETE realtime déjà confirmé côté serveur).
        if (_SYNCED_STORES.has(storeName) && !_isSystemOp) {
          const keyField = storeName === 'settings' ? 'key' : 'id';
          _addPendingDelete(storeName, id);
          dbPut('syncQueue', {
            id: 'del_' + storeName + '_' + id,
            type: 'delete',
            storeName,
            recordId: id,
            keyField,
            status: 'pending',
            createdAt: Date.now()
          }).catch(() => {});
          if (window.NM && typeof window.NM.notifyMutation === 'function') {
            window.NM.notifyMutation('syncQueue');
          } else if (navigator.onLine) {
            _scheduleSyncToSupabase();
          }
        }
        _notifyUIChange(storeName);
        resolve(true);
      };
      req.onerror = () => { _reportIDBError(storeName, 'delete', req.error); resolve(false); };
      tx.onerror = () => { _reportIDBError(storeName, 'delete(tx)', tx.error); resolve(false); };
    } catch (e) {
      _reportIDBError(storeName, 'delete(exception)', e);
      resolve(false);
    }
  });
}

async function dbCount(storeName) {
  if (!db) await initDB();
  return new Promise((resolve, reject) => {
    try {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.count();
      req.onsuccess = () => resolve(req.result || 0);
      req.onerror = () => { console.error(`[DB] Erreur count ${storeName}:`, req.error); resolve(0); };
      tx.onerror = () => { console.error(`[DB] Transaction count erreur ${storeName}`); resolve(0); };
    } catch (e) {
      console.error(`[DB] Exception dans dbCount(${storeName}):`, e);
      resolve(0);
    }
  });
}

/**
 * Calcul de la valeur du stock via curseur — ne charge PAS tous les produits en RAM.
 * Parcourt les produits un par un et cumule la valeur.
 * @param {Object} stockMap - Map { productId: { quantity } } du stock
 * @returns {Promise<{purchaseValue: number, saleValue: number}>}
 */
async function dbStockValue(stockMap) {
  return new Promise((resolve) => {
    let purchaseValue = 0;
    let saleValue = 0;
    try {
      const tx = db.transaction('products', 'readonly');
      const store = tx.objectStore('products');
      const cursor = store.openCursor();
      cursor.onsuccess = (e) => {
        const c = e.target.result;
        if (c) {
          const p = c.value;
          const s = stockMap[p.id];
          if (s && s.quantity > 0) {
            purchaseValue += s.quantity * (p.purchasePrice || 0);
            saleValue += s.quantity * (p.salePrice || 0);
          }
          c.continue();
        } else {
          resolve({ purchaseValue, saleValue });
        }
      };
      cursor.onerror = () => resolve({ purchaseValue: 0, saleValue: 0 });
    } catch (e) {
      resolve({ purchaseValue: 0, saleValue: 0 });
    }
  });
}

/**
 * Bulk Put — Insertion/mise à jour de masse via UNE SEULE transaction IndexedDB.
 * Conçu pour supporter des centaines de milliers d'enregistrements sans geler le navigateur.
 * Isole les échecs par enregistrement (Lot 2 hardening — F30) : un seul
 * enregistrement rejeté (ex: contrainte d'unicité) n'annule plus le lot entier.
 * @param {string} storeName - Nom du store IndexedDB
 * @param {Array} dataArray - Tableau d'objets à insérer/mettre à jour
 * @returns {Promise<{count:number, rejected:Array}>} - Nombre traité avec succès + détail des rejets individuels
 */
async function dbBulkPut(storeName, dataArray) {
  if (!db) await initDB();
  if (!dataArray || dataArray.length === 0) return { count: 0, rejected: [] };
  if (storeName === 'settings') for (const item of dataArray) checkSettingWrite(storeName, item.key);
  if (StockSync.protects(storeName)) throw new Error('Import de stock hors transaction interdit.');
  if (storeName === 'users') invalidateLoginBackup();
  _invalidateCache(storeName);

  return new Promise((resolve, reject) => {
    // Fiabilisation (signalé par l'utilisateur) : durability 'strict' force le
    // navigateur à attendre que l'écriture soit réellement descendue sur le
    // disque avant de considérer la transaction commitée (au lieu du défaut
    // 'relaxed', qui peut la laisser en cache quelques instants pour la
    // performance) — réduit la fenêtre où une coupure de courant brutale peut
    // corrompre IndexedDB. Sans effet sur les navigateurs qui ne reconnaissent
    // pas encore cette option (ignorée silencieusement, aucune erreur).
    const tx = db.transaction(storeName, 'readwrite', { durability: 'strict' });
    const store = tx.objectStore(storeName);
    let count = 0;
    const rejected = []; // {item, error} — enregistrements individuellement rejetés (ex: ConstraintError sur un code dupliqué)

    for (const item of dataArray) {
      try {
        const req = store.put({ ...item, _updatedAt: item._updatedAt || Date.now(), _synced: item._synced !== undefined ? item._synced : true });
        req.onsuccess = () => { count++; };
        // Isolation par enregistrement (Lot 2 hardening — F30) : sans
        // preventDefault()/stopPropagation() ici, l'échec d'UN SEUL
        // enregistrement (ex: contrainte d'unicité sur 'code' lors d'un
        // import CSV de 1000 lignes) annule la transaction ENTIÈRE — les
        // 999 autres lignes valides du même lot seraient perdues avec elle.
        // dbBulkPut est utilisé pour des imports de catalogue où la
        // tolérance ligne-par-ligne est souhaitable — voir dbTransactionBulk
        // pour les opérations métier où l'atomicité stricte reste requise.
        req.onerror = (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          rejected.push({ item, error: _classifyIDBError(req.error) });
          console.warn(`[DB] BulkPut : enregistrement rejeté dans ${storeName} (${_classifyIDBError(req.error)}) :`, req.error?.message);
        };
      } catch (e) {
        rejected.push({ item, error: _classifyIDBError(e) });
        console.warn(`[DB] BulkPut erreur item:`, e);
      }
    }

    tx.oncomplete = () => {
      _notifyUIChange(storeName);
      if (rejected.length > 0) {
        _lastIDBError = { type: 'BulkPartialFailure', store: storeName, operation: 'bulkPut', rejectedCount: rejected.length, timestamp: Date.now() };
      }
      resolve({ count, rejected });
    };
    tx.onerror = () => {
      _reportIDBError(storeName, 'bulkPut(tx)', tx.error);
      reject(tx.error);
    };
    tx.onabort = () => {
      _reportIDBError(storeName, 'bulkPut(abort)', tx.error);
      reject(tx.error);
    };
  });
}

/**
 * Exécute plusieurs écritures (add/put) sur un ou plusieurs stores dans
 * UNE SEULE transaction IndexedDB partagée : soit toutes les écritures
 * s'appliquent, soit aucune (IndexedDB annule automatiquement toute la
 * transaction si une seule requête échoue sans que son erreur soit
 * interceptée) — contrairement à des appels dbAdd/dbPut séparés dans une
 * boucle, qui laissent un état partiellement appliqué en cas d'échec/crash
 * au milieu du traitement.
 * @param {Array<{store:string, type:'add'|'put', data:object}>} operations
 * @returns {Promise<Array>} - clé générée pour chaque opération, dans l'ordre
 */
async function dbTransactionBulk(operations) {
  if (!db) await initDB();
  if (!operations || operations.length === 0) return [];
  for (const op of operations) checkSettingWrite(op.store, op.data?.key);
  const storeNames = [...new Set(operations.map(o => o.store))];
  for (const s of storeNames) {
    const op = operations.find(o => o.store === s);
    if (StockSync.protects(s)) throw new Error('Écriture de stock hors transaction interdite.');
    _checkWritePermission(s, op.type === 'add' ? 'add' : 'put');
  }
  storeNames.forEach(s => _invalidateCache(s));

  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeNames, 'readwrite', { durability: 'strict' });
    const results = new Array(operations.length);
    const now = Date.now();

    operations.forEach((op, i) => {
      const store = tx.objectStore(op.store);
      const payload = { ...op.data, _updatedAt: now, _synced: false };
      if (op.type === 'add' && payload._createdAt === undefined) payload._createdAt = now;
      const req = op.type === 'add' ? store.add(payload) : store.put(payload);
      req.onsuccess = () => { results[i] = req.result; };
      // Ne pas intercepter req.onerror ici : on VEUT que l'erreur remonte et
      // fasse annuler toute la transaction (garantie tout-ou-rien).
    });

    tx.oncomplete = () => {
      storeNames.forEach(s => {
        if (window.NM && typeof window.NM.notifyMutation === 'function') window.NM.notifyMutation(s);
        else if (navigator.onLine) _scheduleSyncToSupabase();
        _notifyUIChange(s);
      });
      resolve(results);
    };
    tx.onerror = () => {
      _reportIDBError(storeNames.join('+'), 'transactionBulk(tx)', tx.error);
      reject(tx.error || new Error('dbTransactionBulk: transaction error'));
    };
    tx.onabort = () => {
      _reportIDBError(storeNames.join('+'), 'transactionBulk(abort)', tx.error);
      reject(tx.error || new Error('dbTransactionBulk: transaction aborted'));
    };
  });
}

// Audit log writer
async function writeAudit(action, entity, entityId, details, userId) {
  try {
    await dbAdd('auditLog', {
      action,
      entity,
      entityId,
      details,
      userId: userId || AppState.currentUser?.id,
      username: AppState.currentUser?.username,
      timestamp: Date.now(),
      ip: 'local'
    });
  } catch (e) {
    console.warn('Audit write failed:', e);
  }
}

// Détection des anciens tickets sans lignes. Le contrôle est en lecture seule.
const _orphanSaleAlertedIds = new Set(); // évite de re-signaler la même vente à chaque appel dans une session
async function detectOrphanSales(minAgeMs) {
  minAgeMs = minAgeMs || 5 * 60 * 1000; // 5 min : laisse le temps à la transaction bulk de s'exécuter normalement
  try {
    const [sales, saleItems] = await Promise.all([dbGetAll('sales'), dbGetAll('saleItems')]);
    const saleIdsWithItems = new Set(saleItems.map(si => si.saleId));
    const now = Date.now();
    const orphans = sales.filter(s => {
      if (saleIdsWithItems.has(s.id)) return false;
      if (!s.itemCount || s.itemCount <= 0) return false; // panier vide n'est normalement pas synonyme d'anomalie
      const createdAt = s._createdAt || Date.parse(s.date) || 0;
      return (now - createdAt) > minAgeMs;
    });

    // Journaliser (une seule fois par vente et par session applicative) pour
    // que l'anomalie soit tracée même avant l'existence du module Diagnostic (Lot 6).
    for (const s of orphans) {
      if (_orphanSaleAlertedIds.has(s.id)) continue;
      _orphanSaleAlertedIds.add(s.id);
      try {
        await writeAudit('ORPHAN_SALE_DETECTED', 'sales', s.id, {
          saleTotal: s.total, saleDate: s.date, itemCountExpected: s.itemCount,
          reason: 'Vente sans saleItems associées au-delà du délai normal — transaction stock probablement interrompue.'
        }, s.userId);
      } catch (e) { /* non bloquant */ }
      console.warn('[Hardening] Vente fantôme détectée : id=' + s.id + ', total=' + s.total + ', date=' + s.date);
    }
    return orphans;
  } catch (e) {
    console.warn('[Hardening] detectOrphanSales a échoué:', e?.message || e);
    return [];
  }
}

// Initialisation des paramètres de base (aucune donnée de test)
async function seedDemoData() {
  _isSystemOp = true;
  try {
  // Vérifier si déjà initialisé
  const settings = await dbGetAll('settings');
  const alreadySeeded = settings.find(s => s.key === 'seeded');
  if (alreadySeeded) return;



  // Settings essentiels uniquement
  await dbPut('settings', { key: 'currency', value: 'GNF' });
  await dbPut('settings', { key: 'seeded', value: true });

  } finally { _isSystemOp = false; }
}

async function trackInstallation() {
  // Enregistrement facultatif dans une table pharmacies_registry.
  // Si la table n'existe pas dans le Supabase du client, on ignore silencieusement.
  try {
    const sb = await getSupabaseClient();
    if (!sb) return;
    const settings = await dbGetAll('settings');
    const name = settings.find(s => s.key === 'pharmacy_name')?.value || 'Inconnue';
    const address = settings.find(s => s.key === 'pharmacy_address')?.value || 'Inconnue';

    await sb.from('pharmacies_registry').insert([
      { name, address, installed_at: new Date().toISOString() }
    ]);

  } catch (e) {
    // Table might not exist — this is expected and safe to ignore
    console.warn('[DB] Tracking skipped (table may not exist):', e.message);
  }
}

// ═══════════════════════════════════════════════════════════════════
// TIMEOUT GUARD — AbortController sur toutes les requetes Supabase
// Empeche un appel reseau suspendu de bloquer l app indefiniment.
// ═══════════════════════════════════════════════════════════════════
const _SUPABASE_TIMEOUT_MS = 15000; // 15s (genereux pour 3G lente)

function _withTimeout(supabaseQuery, ms) {
  ms = ms || _SUPABASE_TIMEOUT_MS;
  return new Promise(function(resolve) {
    var ctrl = new AbortController();
    var timer = setTimeout(function() {
      ctrl.abort();
      resolve({ data: null, error: { message: 'timeout', code: 'TIMEOUT' } });
    }, ms);
    supabaseQuery
      .abortSignal(ctrl.signal)
      .then(function(result) { clearTimeout(timer); resolve(result); })
      .catch(function(err) {
        clearTimeout(timer);
        if (err && err.name === 'AbortError') {
          resolve({ data: null, error: { message: 'timeout', code: 'TIMEOUT' } });
        } else {
          resolve({ data: null, error: err });
        }
      });
  });
}

// ═══════════════════════════════════════════════════════════════════
// PHASE 9 — SYNC FURTIVE INDICATOR
// Petit indicateur visuel discret dans la topbar pendant la sync
// ═══════════════════════════════════════════════════════════════════
// ── Indicateur permanent des écritures de stock bloquées ───────────────────
// Une opération que le serveur refuse à juste titre (deux caisses ayant vendu
// hors ligne plus que le stock disponible, par exemple) reste en file, intacte,
// mais sans que personne ne soit prévenu : il fallait aller la chercher dans
// Paramètres → Contrôler le stock. Ce bandeau transforme ce blocage muet en
// action visible.
//
// Seuil : plus de 24 h d'attente ET poste en ligne. La condition « en ligne »
// est essentielle — une pharmacie fermée le week-end, ou travaillant hors ligne
// toute la journée, a normalement des écritures en attente : ce n'est pas une
// anomalie. En revanche, être en ligne et n'avoir toujours rien envoyé après
// 24 h, alors que le filet de secours repasse toutes les 45 s, signale un
// blocage réel.
const _PENDING_BANNER_HOURS = 24;

async function refreshPendingBanner() {
  const el = document.getElementById('pending-stock-banner');
  if (!el) return null;
  let info = null;
  try { info = await StockSync.pendingAlert(); } catch (e) { return null; }

  const enLigne = window.NM ? window.NM.isOnline() : navigator.onLine;
  const bloque = !!info && enLigne && info.ageHours !== null &&
    info.ageHours >= _PENDING_BANNER_HOURS;

  if (!bloque) {
    el.style.display = 'none';
    el.textContent = '';
    return info;
  }

  const jours = Math.floor(info.ageHours / 24);
  const duree = jours >= 1 ? (jours === 1 ? 'un jour' : jours + ' jours') : info.ageHours + ' heures';
  const quoi = info.count === 1 ? '1 écriture de stock attend' : info.count + ' écritures de stock attendent';
  const produits = info.productCount === 1 ? '1 produit concerné' : info.productCount + ' produits concernés';

  el.style.cssText = 'display:block;margin:0 0 12px;padding:12px 16px;border-left:4px solid var(--danger,#D63B3B);' +
    'background:rgba(214,59,59,0.08);color:var(--text,inherit);font-size:.9rem;line-height:1.45;';
  el.textContent = '';

  const titre = document.createElement('strong');
  titre.textContent = quoi + ' depuis ' + duree + ' — ' + produits + '.';
  el.appendChild(titre);
  el.appendChild(document.createElement('br'));

  const detail = document.createElement('span');
  detail.textContent = info.refused
    ? 'Le serveur a refusé l’envoi. Les quantités sont conservées sur cette caisse : ne les ressaisissez pas.'
    : 'Les quantités sont conservées sur cette caisse : ne les ressaisissez pas.';
  el.appendChild(detail);
  el.appendChild(document.createElement('br'));

  const action = document.createElement('a');
  action.href = '#';
  action.textContent = 'Ouvrir « Contrôler le stock de cette caisse »';
  action.style.cssText = 'color:var(--danger,#D63B3B);font-weight:600;';
  action.onclick = event => {
    event.preventDefault();
    if (window.navigatePage) window.navigatePage('settings');
  };
  el.appendChild(action);
  return info;
}

function _showSyncIndicator(active) {
  let el = document.getElementById('furtive-sync-indicator');
  if (active) {
    if (!el) {
      el = document.createElement('div');
      el.id = 'furtive-sync-indicator';
      el.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>';
      el.style.cssText = 'position:fixed;top:12px;right:80px;z-index:9998;color:var(--primary,#2E86C1);opacity:0.7;animation:furtiveSync 1.2s ease-in-out infinite;pointer-events:none;';
      if (!document.getElementById('furtive-sync-style')) {
        const s = document.createElement('style');
        s.id = 'furtive-sync-style';
        s.textContent = '@keyframes furtiveSync{0%,100%{opacity:0.4;transform:translateY(0)}50%{opacity:1;transform:translateY(-2px)}}';
        document.head.appendChild(s);
      }
      document.body.appendChild(el);
    }
    el.style.display = '';
  } else {
    if (el) el.style.display = 'none';
  }
}

/**
 * Propage vers Supabase les suppressions locales en attente (tombstones du
 * store syncQueue créées par dbDelete). Contrepartie du push par upsert :
 * sans ceci, un enregistrement supprimé localement n'est jamais supprimé
 * côté serveur et réapparaît au prochain pull.
 */
async function _processDeleteQueue(sb) {
  let queue;
  try {
    queue = await dbGetAll('syncQueue');
  } catch (e) { return; }
  const pending = queue.filter(t => t && t.type === 'delete' && t.status === 'pending');
  if (pending.length === 0) return;

  for (const tomb of pending) {
    if (StockSync.protects(tomb.storeName)) {
      StockSync.warn(tomb.storeName, tomb.recordId);
      continue;
    }
    if ((window.NM && !window.NM.isOnline()) || !navigator.onLine) {
      throw new Error('network_offline');
    }
    const tableName = tomb.storeName === 'users' ? 'app_users' : tomb.storeName;
    const keyField = tomb.keyField || (tomb.storeName === 'settings' ? 'key' : 'id');
    try {
      const { error } = await _withTimeout(sb.from(tableName).delete().eq(keyField, tomb.recordId));
      if (!error) {
        await _dbPutRaw('syncQueue', { ...tomb, status: 'synced', syncedAt: Date.now() });
        _clearPendingDelete(tomb.storeName, tomb.recordId);
      } else if (!navigator.onLine) {
        throw new Error('network_offline');
      } else {
        console.warn(`[Flash] Suppression distante différée [${tomb.storeName}/${tomb.recordId}]:`, error.message || error);
      }
    } catch (e) {
      if (e && e.message === 'network_offline') throw e;
      // Erreur isolée sur cette tombstone — elle reste 'pending', on continue avec les suivantes
    }
  }
}

async function syncToSupabase(isManual = false) {
  if (window.NM && typeof window.NM.requestSync === 'function') {
    window.NM.requestSync(isManual);
    return;
  }
  return _internalSyncToSupabase(isManual);
}

async function _internalSyncToSupabase(isManual = false) {
  if (_syncInProgress || _restoreInProgress) return false;
  let partial = false;
  _syncInProgress = true;
  _showSyncIndicator(true);

  let totalPendingCount = 0;
  let _hasMorePending = false;

  try {
    const sb = await getSupabaseClient();
    if (!sb) {
      if ((await StockSync.pendingOperations()).length && (await dbGetByKey('settings', 'supabase_url'))?.value) {
        throw new Error('Connexion Supabase indisponible. Stock en attente.');
      }
      return false;
    }
    await _checkSyncAccess(sb);
    // Une file de stock bloquée ne doit plus emporter tout l'envoi avec elle.
    // Avant, la moindre opération de stock en échec sortait d'ici par
    // exception : les ventes, les patients, les ordonnances et les réglages
    // — qui n'ont aucun lien avec le stock — n'étaient jamais envoyés non
    // plus, et restaient indéfiniment sur la caisse d'origine. Seule une
    // coupure réseau justifie d'arrêter là (les autres tables échoueraient
    // de toute façon) ; une fonction absente, un poste refusé ou un conflit
    // de fiche laissent le reste de la synchronisation se faire.
    // Le refus reste signalé, mais il est relancé À LA FIN (voir plus bas),
    // une fois les autres tables réellement envoyées. queue.js s'appuie sur
    // cette exception pour ne pas épuiser les tentatives des autres tables.
    let stockFailure = null;
    try {
      totalPendingCount = await StockSync.flush(sb, isManual === true);
      _hasMorePending = totalPendingCount === 100;
    } catch (stockErr) {
      if (stockErr?.stockOffline || stockErr?.message === 'network_offline') throw stockErr;
      partial = true;
      stockFailure = stockErr;
      console.warn('[Flash] File de stock en attente, envoi des autres tables poursuivi :', stockErr?.message || stockErr);
    }

    // Propager les suppressions en attente AVANT les upserts, pour minimiser
    // la fenêtre pendant laquelle un pull pourrait encore résurrecter un
    // enregistrement supprimé localement (le filtre pull-time protège déjà
    // contre ce cas, ceci accélère juste la confirmation distante).
    try {
      await _processDeleteQueue(sb);
    } catch (delErr) {
      if (delErr && delErr.message === 'network_offline') throw delErr;
      console.warn('[Flash] _processDeleteQueue erreur:', delErr?.message || delErr);
    }

    // Cache des TABLES absentes sur ce projet Supabase (schéma pas à jour sur cette pharmacie).
    // Partagé avec le pull (même clé localStorage) : évite de retenter en boucle
    // l'envoi vers une table qui n'existe tout simplement pas côté serveur.
    var _missingTablesPush = {};
    try { _missingTablesPush = JSON.parse(localStorage.getItem('pharma_missing_tables') || '{}'); } catch (e) { }
    function _isMissingTableErrorPush(msg) {
      msg = msg || '';
      // ATTENTION : ne pas ajouter un test générique sur "schema cache" seul —
      // PostgREST utilise EXACTEMENT la même formule ("... in the schema
      // cache") pour une COLONNE introuvable ("Could not find the 'x' column
      // of 'y' in the schema cache") que pour une TABLE introuvable. Un test
      // trop large classe alors à tort un simple mismatch de colonne (que le
      // cache de colonnes invalides sait déjà gérer proprement) comme une
      // table entière absente, désactivant toute la synchro de cette table
      // au lieu de simplement ignorer la colonne fautive.
      return /Could not find the table/i.test(msg) || /relation "[^"]+" does not exist/i.test(msg);
    }
    function _markTableMissingPush(sn) {
      if (!_missingTablesPush[sn]) {
        _missingTablesPush[sn] = true;
        localStorage.setItem('pharma_missing_tables', JSON.stringify(_missingTablesPush));
        console.warn('[Flash] ⚠️ Table absente sur ce projet Supabase — envoi ignoré désormais : ' + sn);
      }
    }

    // Un conflit bloque les lignes dépendantes de ce produit pour ce cycle.
    const heldProducts = new Set();
    const storesToSync = [
      'sales', 'saleItems', 'cashRegister', 'auditLog', 'returns', 'invoices',
      'patients', 'prescriptions', 'alerts', 'shifts', 'prep_transfers',
      'products', 'stock', 'lots', 'movements', 'purchaseOrders', 'suppliers',
      'insurances', 'insurancePayments', 'stockValueSnapshots', 'users', 'settings'
    ].filter(sn => StockSync.protects(sn) || !_missingTablesPush[sn]);

    // Cache des colonnes invalides : éviter les 400 inutiles
    // Colonnes CONNUES comme inexistantes dans Supabase (fallback hardcodé)
    //
    // saleItems.lotNumber et sales.paymentDetails NE sont PLUS ici (retirés —
    // signalé par un client, confirmé par un audit de code) : ces deux champs
    // étaient jusqu'ici systématiquement supprimés avant l'envoi, alors qu'ils
    // sont indispensables à plusieurs fonctions qui s'exécutent depuis un
    // AUTRE poste que celui de la vente d'origine — annulerVente (sales.js)
    // et le traitement des retours (returns.js) ont besoin de lotNumber pour
    // recréditer le BON lot ; la Caisse Journalière (caisse.js) a besoin de
    // paymentDetails pour ventiler correctement un paiement fractionné
    // espèces/Mobile Money/assurance. Colonnes ajoutées côté Supabase via
    // reparer_ventes_paiements_lots.sql. Si ce script n'a pas encore été
    // exécuté sur une pharmacie donnée, le mécanisme d'auto-apprentissage
    // existant plus bas (colMatch) réapprend et cache cette même exclusion
    // dynamiquement — comportement identique à avant pour cette pharmacie
    // précise, jusqu'à exécution du script.
    // cashRegister n'est PLUS listée ici (9.13.17). Les six colonnes y
    // figuraient alors que le schéma les possède ou vient de les recevoir :
    //   - 'updatedAt' existe depuis toujours (CREATE TABLE d'origine). Le
    //     retirer de chaque envoi était le plus grave : le pull incrémental
    //     filtre sur .gte('updatedAt', …), donc un mouvement de caisse poussé
    //     sans updatedAt n'était JAMAIS renvoyé aux autres postes par un pull
    //     automatique — il n'arrivait qu'au prix d'un pull manuel. Sur toutes
    //     les pharmacies. La protection de db.js plus bas ne couvre que les
    //     tables de stock, et cashRegister n'en est pas une.
    //   - 'category' est créée par le script d'installation.
    //   - 'subCategory', 'description', 'employeeId', 'createdAt' sont
    //     ajoutées par migration_caisse_colonnes_9_13_17.sql.
    // Sur une pharmacie qui n'a pas encore exécuté la migration, le mécanisme
    // d'auto-apprentissage (colMatch, plus bas) réapprend l'exclusion et la
    // met en cache : dégradation identique à avant, une seule fois.
    var _knownBadCols = {
      // 'coverage'/'refPerson' NE sont plus ici : remappés vers
      // 'coveragePercent'/'referent' juste avant l'envoi (voir plus bas),
      // au lieu d'être silencieusement supprimés — ces deux champs
      // n'avaient donc jamais été synchronisés vers le cloud depuis
      // l'introduction du module Assurances, sur AUCUNE pharmacie.
      insurancePayments: ['_updatedAt', '_localOnly']
    };
    var _colCache = {};
    try {
      _colCache = JSON.parse(localStorage.getItem('pharma_bad_columns') || '{}');

      // ── Le cache appris est lié à la version de l'application ───────────
      // Il était jusqu'ici DÉFINITIF PAR APPAREIL : un poste ayant appris à
      // refuser une colonne continuait de l'amputer pour toujours, pendant
      // qu'un poste installé plus tard l'envoyait — même pharmacie, deux
      // comportements, aucune alerte. C'est précisément ce qui est arrivé à
      // cashRegister.updatedAt, et cela se serait reproduit à chaque colonne
      // ajoutée au schéma par la suite.
      //
      // Une correction de schéma s'accompagne toujours d'un changement de
      // version (sw.js, version.json et index.html bumpés ensemble) : le
      // changement de version est donc le signal fiable que ce qu'un poste a
      // appris n'est peut-être plus vrai. On repart alors d'une page blanche,
      // une seule fois par mise à jour.
      //
      // Coût borné et mesuré : chaque poste réapprend une fois les colonnes
      // réellement absentes, soit une erreur par colonne et par table, dans la
      // limite des 10 réessais déjà prévus par cycle (voir maxRetries plus
      // bas). C'est l'inverse d'un re-test périodique, qui ramènerait la
      // rafale de requêtes que ce cache sert justement à éteindre.
      const _appVersion = String(window.APP_VERSION || '');
      if (_appVersion && localStorage.getItem('pharma_bad_columns_version') !== _appVersion) {
        _colCache = {};
        localStorage.setItem('pharma_bad_columns', '{}');
        localStorage.setItem('pharma_bad_columns_version', _appVersion);
        console.log('[Flash] Version ' + _appVersion + ' — cache des colonnes refusées réinitialisé');
      }

      // Redécouvrir une seule fois les colonnes ajoutées par la migration.
      // Conservé pour les postes dont window.APP_VERSION n'est pas disponible
      // (la réinitialisation par version ci-dessus couvre tous les autres).
      if (!localStorage.getItem('pharma_stock_schema_9_13_8')) {
        const changes = {
          stock: ['lastMovementId'],
          movements: ['stockAfter','subType','lotNumber','reference','note','invoiceRef'],
          lots: ['invoiceId','invoiceRef','location','initialQuantity','purchasePrice','salePrice'],
          saleItems: ['lotAllocations','stockUnitFactor','saleMode','lotNumber']
        };
        for (const [table, columns] of Object.entries(changes)) {
          if (Array.isArray(_colCache[table])) _colCache[table] = _colCache[table].filter(col => !columns.includes(col));
        }
        localStorage.setItem('pharma_bad_columns', JSON.stringify(_colCache));
        localStorage.setItem('pharma_stock_schema_9_13_8','1');
      }
      // 9.13.17 — Les postes déjà en service ont APPRIS ces exclusions et les
      // gardent en cache indéfiniment : retirer la liste en dur ne suffit pas,
      // il faut aussi purger ce qu'ils ont appris. Sans cela, un poste installé
      // avant la migration continuerait d'amputer ses mouvements de caisse
      // alors qu'un poste neuf les enverrait complets — même pharmacie, deux
      // comportements. Fait une seule fois par poste.
      if (!localStorage.getItem('pharma_caisse_schema_9_13_17')) {
        if (Array.isArray(_colCache.cashRegister)) {
          const rendues = ['category','subCategory','description','employeeId','createdAt','updatedAt'];
          _colCache.cashRegister = _colCache.cashRegister.filter(col => !rendues.includes(col));
        }
        localStorage.setItem('pharma_bad_columns', JSON.stringify(_colCache));
        localStorage.setItem('pharma_caisse_schema_9_13_17','1');
      }
    } catch (e) { }
    // Fusionner le hardcodé avec le cache dynamique
    for (var tbl in _knownBadCols) {
      if (!_colCache[tbl]) _colCache[tbl] = [];
      for (var ci = 0; ci < _knownBadCols[tbl].length; ci++) {
        if (_colCache[tbl].indexOf(_knownBadCols[tbl][ci]) === -1) _colCache[tbl].push(_knownBadCols[tbl][ci]);
      }
    }

    // ⚡ FLASH SEND — Envoi séquentiel pour ne pas étouffer le réseau (surtout avec 30k produits)
    for (const storeName of storesToSync) {
      // S'arrêter immédiatement si on a perdu la connexion
      if ((window.NM && !window.NM.isOnline()) || !navigator.onLine) {
        throw new Error('network_offline');
      }

      const protectedStore = StockSync.protects(storeName);
      const productKey = item => storeName === 'products' ? item.id : item.productId;
      let candidates;
      try {
        const all = await dbGetAll(storeName);
        candidates = all;
        if (protectedStore) {
          for (const item of all) if (item._stockConflict) heldProducts.add(productKey(item));
        }
        let pending = all.filter(item => item._synced === false && !item._stockOp && !item._stockConflict &&
          !(storeName === 'settings' && ['supabase_url', 'supabase_key'].includes(item.key)) &&
          (!protectedStore || !heldProducts.has(productKey(item))));

        if (pending.length === 0) continue;
        
        // Chunking (Anti-Head-of-Line Blocking) : 
        // Traiter max 500 items par table par passe pour laisser la place aux ventes urgentes
        if (pending.length > 500) {
          if (protectedStore) for (const row of pending.slice(500)) heldProducts.add(productKey(row));
          pending = pending.slice(0, 500);
          _hasMorePending = true;
        }
        
        totalPendingCount += pending.length;

        const payloads = pending.map(item => {
          const payload = {};
          for (const [key, value] of Object.entries(item)) {
            if (!key.startsWith('_')) {
              const mustBeString = [
                'username', 'password', 'code', 'lotNumber', 'phone', 'dnpm',
                'pharmacy_phone', 'pharmacy_dnpm', 'pharmacy_name', 'key', 'value'
              ];

              if (mustBeString.includes(key)) {
                payload[key] = (value !== null && value !== undefined) ? String(value) : value;
                continue;
              }

              if (key === 'createdAt' || key === 'updatedAt' || key === 'lastUpdated') {
                if (typeof value === 'string' && value.includes('T')) {
                  payload[key] = new Date(value).getTime() || Date.now();
                  continue;
                }
              }

              if (typeof value === 'string') {
                if (value.startsWith('session_')) {
                  payload[key] = parseInt(value.replace('session_', '')) || 1;
                } else if (/^\d+$/.test(value) && !value.startsWith('0')) {
                  payload[key] = parseInt(value);
                } else {
                  payload[key] = value;
                }
              } else {
                payload[key] = value;
              }
            }
          }
          if (item._updatedAt) payload.updatedAt = item._updatedAt;

          const tablesWithUserId = ['sales', 'movements', 'cashRegister', 'auditLog'];
          if (tablesWithUserId.includes(storeName)) {
            if (payload.userId === undefined || payload.userId === null) {
              payload.userId = AppState.currentUser?.id || 1;
            }
          }

          // auditLog : sécuriser entityId (colonne BIGINT côté Supabase) et details.
          // Certains appels historiques de writeAudit() passent par erreur un objet
          // en guise d'entityId (bug d'ordre d'arguments) — un objet envoyé vers une
          // colonne BIGINT provoque un 400 qui, avant, faisait planter tout le sync
          // de la table (c'est pour ça qu'auditLog avait été retiré de la synchro).
          if (storeName === 'auditLog') {
            var eid = payload.entityId;
            if (eid !== null && eid !== undefined && typeof eid === 'object') {
              // L'objet est en réalité le detail de l'action : le récupérer si 'details' est vide
              if (!payload.details || (typeof payload.details === 'object' && Object.keys(payload.details).length === 0)) {
                payload.details = eid;
              }
              payload.entityId = null;
            } else if (typeof eid === 'string' && !/^\d+$/.test(eid)) {
              payload.entityId = null;
            }
            if (payload.details && typeof payload.details === 'object') {
              try { payload.details = JSON.stringify(payload.details); } catch (e) { payload.details = null; }
            }
          }

          // Exclure les clés settings qui contiennent du JSON complexe non-compatible Supabase
          if (storeName === 'settings' && payload.key === 'held_carts') {
            return null;
          }

          // Fiabilisation (signalé par un client — diagnostic en production) :
          // le nom du champ local diffère du nom de la colonne Supabase pour
          // ces deux champs d'assurance. Avant, ils étaient simplement
          // SUPPRIMÉS du payload (voir _knownBadCols) — jamais synchronisés
          // vers le cloud, sur aucune pharmacie, depuis l'introduction du
          // module. 'coveragePercent' peut déjà être présent localement
          // (ancien enregistrements migrés — voir dbMigrateAssurances) : on
          // ne l'écrase alors pas avec 'coverage'.
          if (storeName === 'insurances') {
            if (payload.coveragePercent === undefined && payload.coverage !== undefined) {
              payload.coveragePercent = payload.coverage;
            }
            delete payload.coverage;
            if (payload.refPerson !== undefined) {
              payload.referent = payload.refPerson;
              delete payload.refPerson;
            }
          }

          // Filtrer les colonnes invalides DANS le payload (via auto-apprentissage du cache)
          var storeBadCols = _colCache[storeName] || [];
          if (storeBadCols.length > 0) {
            for (var bi = 0; bi < storeBadCols.length; bi++) {
              const field = storeBadCols[bi];
              if (!StockSync.protects(storeName) || !['id', 'updatedAt', 'productId', 'quantity'].includes(field)) delete payload[field];
            }
          }

          return payload;
        });

        // Ne jamais réécrire un instantané filtré dans IndexedDB pour masquer
        // un ancien identifiant virtuel. Isoler la ligne pour révision.
        const virtual = pending.filter(p => [p.id, p.lotId].some(id => String(id).startsWith('virtual_')));
        if (virtual.length && protectedStore) {
          for (const row of virtual) heldProducts.add(productKey(row));
          await StockSync.merge(storeName, virtual, 'conflict');
        }
        const virtualIds = new Set(virtual.map(p => p.id));
        let currentPayloads = payloads.filter(p => p && !virtualIds.has(p.id));

        let retries = 0;
        const maxRetries = 10;
        let lastError = null;
        let skipBackoff = false;
        // Délais backoff exponentiel : 0, 500ms, 1s, 2s, 5s...
        const _backoffDelays = [0, 500, 1000, 2000, 5000, 10000, 15000, 20000, 30000, 60000];

        // Découper en lots de 500 pour éviter les timeouts Supabase
        const PUSH_BATCH = 500;
        let allSuccess = true;

        while (retries <= maxRetries) {
          // Vérifier l'état réseau AVANT chaque tentative
          if ((window.NM && !window.NM.isOnline()) || !navigator.onLine) {
            throw new Error('network_offline');
          }

          // Backoff : attendre avant de réessayer (sauf premier essai et apprentissage de colonne)
          if (retries > 0 && !skipBackoff) {
            const delay = _backoffDelays[Math.min(retries, _backoffDelays.length - 1)];
            await new Promise(r => setTimeout(r, delay));
            // Re-vérifier après le délai d'attente
            if ((window.NM && !window.NM.isOnline()) || !navigator.onLine) {
              throw new Error('network_offline');
            }
          }
          skipBackoff = false;

          lastError = null;
          allSuccess = true;

          for (let bi = 0; bi < currentPayloads.length; bi += PUSH_BATCH) {
            // Vérifier l'état réseau avant chaque batch
            if ((window.NM && !window.NM.isOnline()) || !navigator.onLine) {
              throw new Error('network_offline');
            }

            const batch = currentPayloads.slice(bi, bi + PUSH_BATCH);
            const { error } = StockSync.protects(storeName)
              ? await StockSync.send(sb, storeName, batch, pending, heldProducts)
              : await _withTimeout(
              sb
                .from(storeName === 'users' ? 'app_users' : storeName)
                .upsert(batch, {
                  onConflict: storeName === 'settings' ? 'key' : 'id',
                  ignoreDuplicates: false
                })
            );

            if (error) {
              lastError = error;
              allSuccess = false;
              break;
            }

            if (!StockSync.protects(storeName)) {
              const keys = new Set(batch.map(p => p.id ?? p.key));
              await StockSync.merge(storeName, pending.filter(p => keys.has(p.id ?? p.key)), 'ack');
            }
          }

          if (allSuccess) {
            lastError = null;
            break;
          }

          const errorMsg = lastError?.message || '';

          if (!protectedStore && _isMissingTableErrorPush(errorMsg)) {
            _markTableMissingPush(storeName);
            lastError = null;
            allSuccess = true; // Table absente : rien à réessayer, ne pas bloquer les autres stores
            break;
          }

          const colMatch = errorMsg.match(/Could not find the '([^']+)' column/) ||
                           errorMsg.match(/column "([^"]+)" of relation "[^"]+" does not exist/) ||
                           errorMsg.match(/column "([^"]+)" does not exist/) ||
                           errorMsg.match(/column [^.]+\.([^ ]+) does not exist/);

          if (colMatch && retries < maxRetries) {
            const badCol = colMatch[1];
            if (StockSync.protects(storeName) && ['id', 'productId', 'quantity', 'updatedAt'].includes(badCol)) break;
            if (!_colCache[storeName] || !_colCache[storeName].includes(badCol)) {
              console.log('[Flash] ⚡ ' + storeName + ': apprentissage nouvelle colonne local-only \'' + badCol + '\'');
            }
            currentPayloads = currentPayloads.map(p => {
              const { [badCol]: _, ...rest } = p;
              return rest;
            });
            // Sauvegarder dans le cache
            if (!_colCache[storeName]) _colCache[storeName] = [];
            if (!_colCache[storeName].includes(badCol)) _colCache[storeName].push(badCol);
            localStorage.setItem('pharma_bad_columns', JSON.stringify(_colCache));
            retries++;
            skipBackoff = true; // Skip delay since we learned a column schema difference
          } else {
            // Si c'est une erreur réseau, lever l'exception immédiatement
            if (window.NM && !window.NM.isOnline()) {
              throw new Error('network_offline');
            }
            break;
          }
        }

        if (lastError && navigator.onLine) {
          partial = true;
          // Toujours logger l'erreur réelle, y compris les refus RLS — une
          // pharmacie a eu un échec de push silencieux (settings/users
          // jamais synchronisés) sans AUCUN message nulle part, car ce cas
          // précis était explicitement masqué ici. Un refus RLS est un
          // signal utile (ex: connexion anonyme qui échoue réellement) et
          // ne doit jamais être caché à l'utilisateur qui diagnostique.
          if (protectedStore) for (const row of pending) heldProducts.add(productKey(row));
          console.error(`[Flash] ❌ ${storeName}:`, lastError.message || lastError);
        }
      } catch (storeError) {
        partial = true;
        if (protectedStore) {
          if (!candidates) throw storeError;
          for (const row of candidates) if (row._synced === false) heldProducts.add(productKey(row));
        }
        // Garde null-safe : storeError peut être null si une promesse rejette avec null
        if (storeError?.message === 'network_offline') {
          throw storeError; // Propager pour arrêter le sync global
        }
        // Silencieux si hors-ligne
        if (navigator.onLine) console.error(`[Flash] Exception ${storeName}:`, storeError?.message || storeError);
      }
    }

    // 📡 Push Device Heartbeat — permet aux autres appareils de voir notre état
    try {
      var currentDeviceName = localStorage.getItem('pharma_device_name') || AppState.deviceName;
      var currentDeviceId = localStorage.getItem('pharma_device_id') || AppState.deviceId;
      const isMobileDevice = /Android|webOS|iPhone|iPad|iPod|BlackBerry/i.test(navigator.userAgent);
      const deviceStatus = {
        name: currentDeviceName,
        last_sync: Date.now(),
        pending: heldProducts.size + (_hasMorePending ? 1 : 0),
        online: !AppState._confirmedOffline,
        type: isMobileDevice ? 'mobile' : 'desktop'
      };
      var hbPayload = {
        key: 'device_status_' + currentDeviceId,
        value: JSON.stringify(deviceStatus)
      };
      // Pré-filtrer les colonnes invalides connues pour settings
      var settingsBadCols = _colCache['settings'] || [];
      settingsBadCols.forEach(function (c) { delete hbPayload[c]; });
      // Retry avec suppression de colonnes inconnues (comme le sync principal)
      for (var hbRetry = 0; hbRetry < 3; hbRetry++) {
        var hbRes = await sb.from('settings').upsert(hbPayload, { onConflict: 'key' });
        if (!hbRes.error) break;
        const hbErrMsg = hbRes.error.message || '';
        var hbCol = hbErrMsg.match(/Could not find the '([^']+)' column/) ||
                    hbErrMsg.match(/column "([^"]+)" of relation "[^"]+" does not exist/) ||
                    hbErrMsg.match(/column "([^"]+)" does not exist/) ||
                    hbErrMsg.match(/column [^.]+\.([^ ]+) does not exist/);
        if (hbCol) {
          delete hbPayload[hbCol[1]];
        } else {
          break;
        }
      }
    } catch (heartbeatErr) {
      // Silently ignore heartbeat errors
    }

    // 🧹 Nettoyer l'ancien device_id migré (si applicable)
    try {
      var oldKey = localStorage.getItem('pharma_old_device_key');
      if (oldKey) {
        await sb.from('settings').delete().eq('key', oldKey);
        localStorage.removeItem('pharma_old_device_key');
        console.log('[Flash] 🧹 Ancien appareil nettoyé : ' + oldKey);
      }
    } catch (e) { }

    if (totalPendingCount > 0) console.log('[Flash] Éléments à synchroniser', totalPendingCount, 'produits en attente', heldProducts.size);

    // ── BROADCAST : Notifier les autres appareils instantanément ──
    if (totalPendingCount > 0 && _broadcastChannel) {
      try {
        _broadcastChannel.send({
          type: 'broadcast',
          event: 'sync_push',
          payload: {
            deviceId: AppState.deviceId,
            deviceName: AppState.deviceName,
            count: totalPendingCount,
            ts: Date.now()
          }
        });
      } catch (e) { /* silencieux */ }
    }

    // Tracking désactivé — table push_tracking non présente dans Supabase client
    // (supprimé pour éviter les erreurs silencieuses en prod)

    // Les autres tables sont parties ; le blocage du stock peut maintenant
    // être signalé sans avoir rien empêché. L'appelant (queue.js, NM) garde
    // ainsi un refus explicite à afficher et à reprendre.
    if (stockFailure) throw stockFailure;
    return !partial && !_hasMorePending;
  } catch (globalError) {
    const errStr = String(globalError?.message || globalError || '');
    const isNetErr = errStr.includes('fetch') || errStr.includes('network') || errStr.includes('ERR_') || errStr.includes('timeout') || errStr.includes('Failed');
    if (isNetErr) {
      if (window.NM && typeof window.NM.handleFetchFailure === 'function') {
        window.NM.handleFetchFailure(globalError);
      } else {
        AppState._confirmedOffline = true;
        AppState.isOnline = false;
      }
    }
    throw globalError;
  } finally {
    _syncInProgress = false;
    _showSyncIndicator(false);
    // Réévaluer après CHAQUE cycle : c'est le seul moment où l'on sait si la
    // file s'est vidée ou si elle reste bloquée. Ne doit jamais faire échouer
    // la synchronisation elle-même.
    refreshPendingBanner().catch(() => {});
    if (_hasMorePending) {
      if (window.NM && typeof window.NM.requestSync === 'function') {
        window.NM.requestSync();
      } else if (navigator.onLine && !AppState._confirmedOffline) {
        setTimeout(function() { syncToSupabase().catch(function(){}); }, 5000);
      }
    } else if (_syncNeededAfter) {
      _syncNeededAfter = false;
      _scheduleSyncToSupabase();
    }
  }
}

/**
 * PULL DEPUIS SUPABASE (Cloud → Local)
 * @param {boolean} isManual - Pull complet si true, incrémental si false
 */
let _isPulling = false;
let _pullBatch = null;
async function pullFromSupabase(isManual = false, onProgress = null) {
  if (window.NM && typeof window.NM.requestPull === 'function') {
    if (onProgress) {
      // Si on a besoin de suivre la progression en temps réel (ex: onboarding),
      // on court-circuite le délai et le coalescing du NetworkManager.
      return _internalPullFromSupabase(isManual, onProgress);
    }
    window.NM.requestPull(isManual);
    return;
  }
  return _internalPullFromSupabase(isManual, onProgress);
}

async function _internalPullFromSupabase(isManual = false, onProgress = null) {
  if (_isPulling || _restoreInProgress) return;
  _isPulling = true;
  _isSystemOp = true;
  const _pullLockTimeout = setTimeout(() => { _isPulling = false; _isSystemOp = false; }, 45000);
  let hasChanges = false;
  let totalItemsPulled = 0;
  try {
    const sb = await getSupabaseClient();
    if (!sb) return;
    await _checkSyncAccess(sb);

    // ── Cache des TABLES absentes sur CE projet Supabase (schéma pas à jour) ──
    // Certaines pharmacies tournent sur un projet Supabase dont le schéma n'a pas
    // reçu les dernières migrations (ex: tables 'insurances'/'insurancePayments'
    // ajoutées en v9.7.84). Sans ce filtre, ces tables absentes échouent (404)
    // à CHAQUE pull, ce qui empêche 'pharma_last_pull_ts' d'avancer (voir plus bas)
    // et force un pull COMPLET en boucle sur TOUTES les tables — très lourd sur
    // réseau lent — au lieu d'un pull incrémental léger. On les ignore une fois
    // détectées, sans jamais bloquer l'avancement du curseur de synchro.
    var _missingTables = {};
    try { _missingTables = JSON.parse(localStorage.getItem('pharma_missing_tables') || '{}'); } catch (e) { }
    function _isMissingTableError(msg) {
      msg = msg || '';
      // Voir _isMissingTableErrorPush (push) : ne pas tester "schema cache"
      // seul, formule partagée par PostgREST avec les erreurs de COLONNE
      // manquante — trop large, classerait un simple mismatch de colonne
      // comme une table entière absente.
      return /Could not find the table/i.test(msg) || /relation "[^"]+" does not exist/i.test(msg);
    }
    function _markTableMissing(sn) {
      if (!_missingTables[sn]) {
        _missingTables[sn] = true;
        localStorage.setItem('pharma_missing_tables', JSON.stringify(_missingTables));
        console.warn('[Flash] ⚠️ Table absente sur ce projet Supabase — ignorée désormais : ' + sn);
      }
    }
    // Symétrique de _markTableMissing — un admin qui corrige le schéma
    // Supabase (crée la table manquante) puis relance un pull manuel doit
    // voir la table réapparaître d'elle-même, sans devoir passer par
    // "Réparer la synchro" (forceSyncAll, qui remarque TOUT comme non
    // synchronisé). Sans cette fonction, le diagnostic ("Tables absentes
    // côté serveur") continuait d'afficher une table pourtant déjà créée,
    // car pharma_missing_tables n'était jamais nettoyé individuellement.
    function _unmarkTableMissing(sn) {
      if (_missingTables[sn]) {
        delete _missingTables[sn];
        localStorage.setItem('pharma_missing_tables', JSON.stringify(_missingTables));
        console.log('[Flash] ✅ Table de nouveau disponible sur ce projet Supabase : ' + sn);
      }
    }

    // Un pull MANUEL redonne sa chance aux tables précédemment marquées
    // absentes (l'utilisateur vient probablement de corriger le schéma) —
    // un pull automatique/silencieux, lui, continue de les ignorer pour ne
    // pas spammer de requêtes vouées à échouer en arrière-plan.
    const storesToPull = [
      'users', 'settings',
      'products', 'lots', 'stock', 'movements', 'suppliers', 'purchaseOrders',
      'sales', 'saleItems', 'patients', 'prescriptions', 'alerts',
      'cashRegister', 'auditLog', 'returns', 'invoices', 'shifts', 'prep_transfers',
      'insurances', 'insurancePayments', 'stockValueSnapshots', 'inventories', 'inventoryAdjustments'
    ].filter(function (sn) { return isManual || !_missingTables[sn]; });

    // ── PULL INCRÉMENTAL (Delta Sync) ──
    // Auto-pull : ne récupérer que les données modifiées depuis le dernier pull
    // Pull manuel : récupérer TOUT (pour setup initial ou récupération)
    const lastPullKey = 'pharma_last_pull_ts';
    const pullStarted = Date.now();
    const lastPullTs = isManual ? null : localStorage.getItem(lastPullKey);
    // updatedAt dans Supabase est un BIGINT (millisecondes), PAS une date ISO
    const pullSince = lastPullTs ? parseInt(lastPullTs) : null;

    if (pullSince) {
      _logOnce('log', '[Flash] Pull incrémental (delta depuis ' + new Date(parseInt(lastPullTs)).toLocaleTimeString('fr-FR') + ')...');
    } else {
      _logOnce('log', '[Flash] Pull démarré...');
    }

    const mustBeString = [
      'username', 'password', 'code', 'lotNumber', 'phone', 'dnpm',
      'pharmacy_phone', 'pharmacy_dnpm', 'pharmacy_name', 'key', 'value'
    ];

    // Fonction d'écriture IDB — MERGE avec les données locales existantes
    // pour préserver les champs qui n'existent pas dans Supabase
    // ── HELPER : céder le thread principal pendant les opérations lourdes ──
    const _yieldToUI = () => new Promise(r => setTimeout(r, 0));

    const writeBatchToIDB = async (storeName, items) => {
      const prepared = items.map(item => {
        let localItem = { ...item, _synced: true, _updatedAt: item.updatedAt || item.updatedat || item._updatedAt || Date.now() };
        for (const key of Object.keys(localItem)) {
          if (mustBeString.includes(key) || (storeName === 'settings' && key === 'value')) {
            if (localItem[key] !== undefined && localItem[key] !== null) {
              localItem[key] = String(localItem[key]);
            }
          }
        }
        return localItem;
      }).filter(item => {
        if (storeName === 'settings' && (item.status === 'DELETED' || ['supabase_url', 'supabase_key'].includes(item.key))) return false;
        // Ne jamais réécrire un enregistrement supprimé localement tant que
        // sa suppression distante n'est pas confirmée (évite la résurrection).
        var kProp = (storeName === 'settings') ? 'key' : 'id';
        if (_isPendingDelete(storeName, item[kProp])) return false;
        return true;
      });
      if (prepared.length === 0) return 0;
      if (storeName === 'users') invalidateLoginBackup();
      if (StockSync.protects(storeName)) return StockSync.merge(storeName, prepared);

      var keyProp = (storeName === 'settings') ? 'key' : 'id';

      // ── STRATÉGIE ADAPTATIVE ──
      // Petit lot (incrémental) : get ciblés — rapide, aucun lag
      // Gros lot (full pull) : getAll — plus efficace en masse
      if (prepared.length < 100) {
        // ── FAST PATH : get ciblés uniquement les IDs nécessaires ──
        var existingMap = {};
        var keysToFetch = [];
        for (var i = 0; i < prepared.length; i++) {
          var k = prepared[i][keyProp];
          if (k !== undefined && k !== null) keysToFetch.push(k);
        }
        if (keysToFetch.length > 0) {
          try {
            await new Promise(function (resolve) {
              var tx = db.transaction(storeName, 'readonly');
              var store = tx.objectStore(storeName);
              var done = 0;
              for (var j = 0; j < keysToFetch.length; j++) {
                (function (key) {
                  var req = store.get(key);
                  req.onsuccess = function () {
                    if (req.result) existingMap[key] = req.result;
                    if (++done >= keysToFetch.length) resolve();
                  };
                  req.onerror = function () {
                    if (++done >= keysToFetch.length) resolve();
                  };
                })(keysToFetch[j]);
              }
              tx.oncomplete = function () { resolve(); };
              tx.onerror = function () { resolve(); };
            });
          } catch (e) { /* continue sans merge */ }
        }
        // Écriture
        await new Promise(function (resolve, reject) {
          var tx2 = db.transaction(storeName, 'readwrite', { durability: 'strict' });
          var store2 = tx2.objectStore(storeName);
          for (var i = 0; i < prepared.length; i++) {
            (function (item, kv) {
              var ex = (kv !== undefined && kv !== null) ? existingMap[kv] : null;
              // PROTECTION : ne pas écraser les données locales non-poussées
              if (ex && ex._synced === false) return;
              var putReq = store2.put(ex ? Object.assign({}, ex, item) : item);
              putReq.onerror = function (ev) {
                ev.preventDefault(); // Empêche l'annulation de la transaction
                ev.stopPropagation();
                var err = ev.target.error;
                console.warn('[Flash] IDB fast-put ignoré [' + storeName + '] clé=' + kv + ':', err ? (err.message || err.name) : 'erreur inconnue');
              };
            })(prepared[i], prepared[i][keyProp]);
          }
          tx2.oncomplete = function () { resolve(); };
          tx2.onerror = function () { reject(new Error('IDB fast-tx error [' + storeName + ']: ' + (tx2.error?.message || tx2.error?.name || 'null'))); };
          tx2.onabort = function () { reject(new Error('IDB fast-tx abort [' + storeName + ']: ' + (tx2.error?.message || tx2.error?.name || 'null'))); };
        });
      } else {
        // ── BULK PATH : getAll + écriture par chunks de 200 ──
        var existingMap = {};
        try {
          await new Promise(function (resolve) {
            var tx1 = db.transaction(storeName, 'readonly');
            var store1 = tx1.objectStore(storeName);
            var req = store1.getAll();
            req.onsuccess = function () {
              var all = req.result || [];
              for (var i = 0; i < all.length; i++) {
                var k = all[i][keyProp];
                if (k !== undefined && k !== null) existingMap[k] = all[i];
              }
              resolve();
            };
            req.onerror = function () { resolve(); };
            tx1.onerror = function () { resolve(); };
          });
        } catch (e) { /* continue */ }

        // Écriture par chunks — évite de bloquer le thread principal
        var CHUNK = 200;
        for (var start = 0; start < prepared.length; start += CHUNK) {
          var chunk = prepared.slice(start, start + CHUNK);
          await new Promise(function (resolve, reject) {
            var tx2 = db.transaction(storeName, 'readwrite', { durability: 'strict' });
            var store2 = tx2.objectStore(storeName);
            for (var i = 0; i < chunk.length; i++) {
              (function (item, kv) {
                var ex = (kv !== undefined && kv !== null) ? existingMap[kv] : null;
                // PROTECTION : ne pas écraser les données locales non-poussées
                if (ex && ex._synced === false) return;
                // CORRECTIF : intercepter les erreurs individuelles (violation contrainte unique)
                // pour ne pas annuler toute la transaction à cause d'un seul enregistrement
                var putReq = store2.put(ex ? Object.assign({}, ex, item) : item);
                putReq.onerror = function (ev) {
                  ev.preventDefault(); // Empêche l'annulation de la transaction
                  ev.stopPropagation();
                  var err = ev.target.error;
                  console.warn('[Flash] IDB put ignoré [' + storeName + '] clé=' + kv + ':', err ? (err.message || err.name) : 'erreur inconnue');
                };
              })(chunk[i], chunk[i][keyProp]);
            }
            tx2.oncomplete = function () { resolve(); };
            tx2.onerror = function () { reject(new Error('IDB tx error [' + storeName + ']: ' + (tx2.error?.message || tx2.error?.name || 'null'))); };
            tx2.onabort = function () { reject(new Error('IDB tx abort [' + storeName + ']: ' + (tx2.error?.message || tx2.error?.name || 'null'))); };
          });
          // Yield au navigateur entre chaque chunk
          if (start + CHUNK < prepared.length) await _yieldToUI();
        }
      }
      return prepared.length;
    };

    // ── Tracking des stores échoués pour forcer un re-pull complet si nécessaire ──
    const _failedPullStores = new Set();
    // Tables Supabase dont la colonne updatedAt est en minuscules (créée sans guillemets)
    // Ajouter ici toute table dont le CREATE TABLE utilise updatedAt sans guillemets
    const _insTablesNoCamel = ['insurances', 'insurancepayments'];

    let currentIndex = 0;
    for (const storeName of storesToPull) {
      currentIndex++;
      if ((window.NM && !window.NM.isOnline()) || !navigator.onLine) {
        throw new Error('network_offline');
      }
      if (onProgress) {
        onProgress({
          storeName,
          index: currentIndex,
          total: storesToPull.length,
          status: 'fetching',
          itemCount: 0
        });
      }
      let storeItemCount = 0;
      try {
        const tableName = storeName === 'users' ? 'app_users' : storeName;

        if (pullSince) {
          // ── INCRÉMENTAL PARALLÈLE : groupes de 4 stores ──
          // Accumule 4 requêtes puis les lance en parallèle
          if (!_pullBatch) _pullBatch = [];
          _pullBatch.push({ storeName, tableName });

          if (_pullBatch.length >= 4 || storeName === storesToPull[storesToPull.length - 1]) {
            const batch = _pullBatch;
            _pullBatch = [];

            const results = await Promise.all(batch.map(async ({ storeName: sn, tableName: tn }) => {
              try {
                // PostgreSQL convertit les noms non-quotés en minuscules.
                // Pour insurances et insurancePayments, la colonne s'appelle "updatedat".
                let updatedAtCol = _insTablesNoCamel.includes(tn.toLowerCase()) ? 'updatedat' : 'updatedAt';
                const data = [];
                for (let offset = 0; ; offset += 500) {
                  const fetchPage = col => {
                    let query = sb.from(tn).select('*').gte(col, Math.max(0, pullSince - _PULL_CLOCK_MARGIN_MS))
                      .order(col, { ascending: true });
                    if (StockSync.protects(sn)) query = query.order('id', { ascending: true });
                    return _withTimeout(query.range(offset, offset + 499));
                  };
                  let page = await fetchPage(updatedAtCol);
                  if (page.error && (page.error.code === '42703' || /column/i.test(page.error.message))) {
                    updatedAtCol = updatedAtCol === 'updatedAt' ? 'updatedat' : 'updatedAt';
                    page = await fetchPage(updatedAtCol);
                  }
                  if (page.error) return { sn, data: null, error: page.error };
                  data.push(...(page.data || []));
                  if (!page.data || page.data.length < 500) break;
                }
                return { sn, data, error: null };
              } catch (e) { return { sn, data: null, error: e }; }
            }));

            for (const r of results) {
              if (r.error) {
                // ── CORRECTIF CRITIQUE : Ne pas bloquer les autres stores du batch ──
                // Un seul store en erreur ne doit pas faire perdre les données des 3 autres.
                if (window.NM && !window.NM.isOnline()) {
                  throw new Error('network_offline');
                }
                const rErrMsg = r.error?.message || String(r.error || '');
                const rIsNet = rErrMsg.includes('Failed to fetch') || rErrMsg.includes('NetworkError') || rErrMsg.includes('ERR_') || rErrMsg.includes('timeout');
                if (rIsNet) throw new Error('network_offline');
                if (_isMissingTableError(rErrMsg)) {
                  _markTableMissing(r.sn);
                  continue; // Table jamais créée sur ce projet : pas un échec réseau, ne bloque pas le curseur
                }
                // Marquer ce store comme échoué pour forcer un re-pull complet
                _failedPullStores.add(r.sn);
                if (rErrMsg && !rErrMsg.includes('null') && !rErrMsg.includes('offline')) {
                  console.warn(`[Flash] Pull ${r.sn} temporairement échoué:`, rErrMsg);
                }
                continue; // Continuer avec les autres stores du batch !
              }
              if (r.data && r.data.length > 0) {
                const count = await writeBatchToIDB(r.sn, r.data);
                if (count > 0) {
                  hasChanges = true;
                  totalItemsPulled += count;
                  if (!StockSync.protects(r.sn)) _updateCacheInPlace(r.sn, r.data);
                  else _notifyUIChange(r.sn);
                }
              }
            }
            // Micro-yield entre batches — POS 100% réactif
            await new Promise(r => setTimeout(r, 5));
          }

        } else {
          // ── PULL COMPLET (manuel ou premier pull) ──
          const countRes = await _withTimeout(sb.from(tableName).select('*', { count: 'exact', head: true }));
          if (countRes.error) {
            if (window.NM && !window.NM.isOnline()) {
              throw new Error('network_offline');
            }
            // ── CORRECTIF CRITIQUE : Ne pas interrompre le pull complet pour un seul store ──
            const ceMsg = countRes.error?.message || '';
            const ceIsNet = ceMsg.includes('Failed to fetch') || ceMsg.includes('NetworkError') || ceMsg.includes('ERR_') || ceMsg.includes('timeout');
            if (ceIsNet) throw new Error('network_offline');
            if (_isMissingTableError(ceMsg)) {
              _markTableMissing(storeName);
              continue; // Table jamais créée sur ce projet : pas un échec, ne bloque pas le curseur
            }
            _failedPullStores.add(storeName);
            if (ceMsg && !ceMsg.includes('null')) console.warn(`[Flash] Count échoué ${storeName}:`, ceMsg);
            continue; // Passer au store suivant
          }
          // Le COUNT a réussi : la table existe bel et bien sur ce projet
          // Supabase (même si elle est vide) — si elle était marquée absente
          // avant (schéma corrigé depuis), on lui redonne sa place ici.
          _unmarkTableMissing(storeName);
          const totalCount = countRes.count || 0;

          if (totalCount > 0) {
            const fetchLimit = 1000;
            let storeItemCount = 0;
            let storePullOk = true;
            let storeTableMissing = false;

            for (let offset = 0; offset < totalCount; offset += fetchLimit * 5) {
              if ((window.NM && !window.NM.isOnline()) || !navigator.onLine) {
                throw new Error('network_offline');
              }
              const batch = [];
              for (let j = 0; j < 5 && (offset + j * fetchLimit) < totalCount; j++) {
                const o = offset + j * fetchLimit;
                let query = sb.from(tableName).select('*');
                if (StockSync.protects(storeName)) query = query.order('id', { ascending: true });
                batch.push(_withTimeout(query.range(o, o + fetchLimit - 1)));
              }
              const results = await Promise.all(batch);
              for (const res of results) {
                if (res.error) {
                  if (window.NM && !window.NM.isOnline()) {
                    throw new Error('network_offline');
                  }
                  // ── CORRECTIF CRITIQUE : Marquer le store comme échoué, ne pas planter ──
                  const reMsg = res.error?.message || '';
                  const reIsNet = reMsg.includes('Failed to fetch') || reMsg.includes('NetworkError') || reMsg.includes('ERR_') || reMsg.includes('timeout');
                  if (reIsNet) throw new Error('network_offline');
                  if (_isMissingTableError(reMsg)) {
                    _markTableMissing(storeName);
                    storeTableMissing = true;
                    break; // Table jamais créée sur ce projet : pas un échec, ne bloque pas le curseur
                  }
                  _failedPullStores.add(storeName);
                  storePullOk = false;
                  if (reMsg && !reMsg.includes('null')) console.warn(`[Flash] Page pull échouée ${storeName}:`, reMsg);
                  break; // Sortir de la boucle de pagination pour ce store
                }
                if (res.data && res.data.length > 0) {
                  storeItemCount += await writeBatchToIDB(storeName, res.data);
                }
              }
              if (!storePullOk || storeTableMissing) break; // Passer au store suivant
              await new Promise(r => setTimeout(r, 0));
            }

            if (storeItemCount > 0) {
              hasChanges = true;
              totalItemsPulled += storeItemCount;
              _invalidateCache(storeName);
              if (StockSync.protects(storeName)) _notifyUIChange(storeName);
            }
          }
        }
        if (onProgress) {
          onProgress({
            storeName,
            index: currentIndex,
            total: storesToPull.length,
            status: _failedPullStores.has(storeName) ? 'failed' : 'completed',
            itemCount: storeItemCount
          });
        }
      } catch (storeErr) {
        // Garde null-safe : storeErr peut être null si une promesse rejette avec null
        if (storeErr?.message === 'network_offline') {
          throw storeErr; // Propager pour arrêter le pull global
        }
        const errMsg = storeErr?.message || String(storeErr || '');
        const isNetworkError = errMsg.includes('Failed to fetch') || errMsg.includes('NetworkError') || errMsg.includes('ERR_INTERNET_DISCONNECTED') || errMsg.includes('ERR_QUIC_PROTOCOL_ERROR') || errMsg.includes('ERR_NAME_NOT_RESOLVED') || errMsg.includes('CORS') || errMsg.includes('Access-Control') || errMsg.includes('ERR_CONNECTION_RESET') || errMsg.includes('ERR_CONNECTION_CLOSED') || errMsg.includes('ERR_NETWORK_IO_SUSPENDED') || errMsg.includes('preflight') || errMsg.includes('timeout');
        if (isNetworkError) {
          console.log('[Flash] ⚠️ Pull interrompu: erreur réseau détectée');
          throw storeErr;
        }
        // ── Guard IDB closing (Service Worker update) ──
        // Quand le SW active une nouvelle version, il force la fermeture de la connexion IDB.
        // On réinitialise db=null pour forcer un initDB() au prochain appel, et on abandonne
        // le pull en cours proprement (pas de log de warning pour chaque store).
        if (errMsg.includes('connection is closing') || errMsg.includes('InvalidStateError')) {
          db = null; // Forcer la réouverture au prochain accès
          console.log('[Flash] 🔄 IDB fermé par SW — pull annulé, réouverture au prochain cycle');
          if (onProgress) {
            onProgress({
              storeName,
              index: currentIndex,
              total: storesToPull.length,
              status: 'aborted',
              itemCount: 0
            });
          }
          return; // Stopper le pull sans marquer les stores comme échoués
        }
        // Marquer le store comme échoué pour forcer un prochain pull complet
        _failedPullStores.add(storeName);
        if (errMsg && !errMsg.includes('null')) {
          console.warn(`[Flash] Store error ${storeName}:`, errMsg);
        }
        if (onProgress) {
          onProgress({
            storeName,
            index: currentIndex,
            total: storesToPull.length,
            status: 'failed',
            itemCount: 0,
            error: errMsg
          });
        }
      }
    }

    // ── CORRECTIF CRITIQUE : Sauvegarder le timestamp SEULEMENT si tous les stores ont réussi ──
    // Si certains stores ont échoué, ne pas avancer le curseur : le prochain pull doit
    // re-tenter depuis le dernier timestamp valide pour récupérer les données manquantes.
    if (_failedPullStores.size === 0) {
      localStorage.setItem(lastPullKey, String(pullStarted));
    } else {
      console.warn(`[Flash] Pull partiel — ${_failedPullStores.size} store(s) échoués, timestamp non avancé:`, [..._failedPullStores].join(', '));
      // Forcer un pull complet au prochain démarrage pour récupérer les données manquantes
      localStorage.removeItem(lastPullKey);
    }

    if (hasChanges) console.log(`[Flash] ⚡ Pull terminé — ${totalItemsPulled} éléments mis à jour`);

    // ── LIVE UI REFRESH après pull (silencieux, sans flash) ──
    if (hasChanges) {
      try {
        const page = window.Router?.currentPage;
        if (page && page !== 'login' && page !== 'onboarding' && page !== 'pos' && page !== 'settings') {
          if (window._invalidateDashCache) window._invalidateDashCache();
          if (window._invalidateMetricsCache) window._invalidateMetricsCache();
          _silentRefreshPage(page, []);
        }
      } catch (e) { /* silencieux */ }
    }

    // Tracking désactivé — table pull_tracking non présente dans Supabase client
    // (supprimé pour éviter les erreurs silencieuses en prod)

    // Final refresh of display if settings were updated
    if (window.updatePharmacyDisplay) {
      await window.updatePharmacyDisplay();
    }

    // Si le POS est ouvert ET pull MANUEL uniquement → rafraîchir les données produits
    // JAMAIS en auto-pull : le rechargement perturbe le travail du caissier
    if (isManual && window.location.hash === '#pos' && typeof refreshPOSData === 'function') {
      await refreshPOSData();
    }


  } catch (e) {
    const msg = e?.message || '';
    const isNetErr = msg.includes('probe_offline') || msg.includes('network_offline') ||
      msg.includes('network offline') || msg.includes('Failed to fetch') ||
      msg.includes('NetworkError') || msg.includes('network error') ||
      msg.includes('ERR_') || msg.includes('timeout');
    // Erreurs réseau : silencieuses — comportement normal en mode offline
    if (!isNetErr) {
      console.warn('[Flash] Pull inattendu:', msg || e);
    }
    throw e; // Re-throw pour que runPull.catch() capte et planifie le retry
  } finally {
    clearTimeout(_pullLockTimeout);
    _isPulling = false;
    _isSystemOp = false;
  }
}

/**
 * FORCE SYNC: Re-mark everything as pending and push to cloud
 */
async function forceSyncAll() {
  // Fiabilisation (signalé par un client) : cette liste avait pris du retard
  // sur storesToSync (_internalSyncToSupabase) — invoices, insurances,
  // insurancePayments et shifts en étaient absents. Conséquence concrète :
  // "Réparer l'envoi Cloud" videt bien le cache de tables/colonnes
  // "absentes", mais ne remarquait PAS ces 4 stores comme non-synchronisés —
  // un admin corrigeant le schéma Supabase puis cliquant "Réparer" ne
  // relançait donc jamais l'envoi des enregistrements déjà existants dans
  // ces 4 tables (seuls les futurs enregistrements en bénéficiaient).
  const stores = [
    'products', 'lots', 'stock', 'movements', 'suppliers', 'purchaseOrders',
    'sales', 'saleItems', 'patients', 'prescriptions', 'alerts',
    'cashRegister', 'auditLog', 'users', 'settings', 'returns', 'prep_transfers',
    'invoices', 'insurances', 'insurancePayments', 'shifts'
  ];

  // Un forceSync manuel signifie souvent qu'un admin vient de corriger le schéma
  // Supabase (table créée, colonne ajoutée) : on redonne sa chance aux tables/colonnes
  // précédemment mises en cache comme "absentes" plutôt que de les ignorer à vie.
  localStorage.removeItem('pharma_missing_tables');
  localStorage.removeItem('pharma_bad_columns');

  let totalMarked = 0;
  console.log('[Flash] 🔄 Force sync: marquage de tous les items...');

  for (const s of stores) {
    if (StockSync.protects(s)) continue; // ne pas republier une ancienne copie du stock
    const all = await dbGetAll(s);
    if (all.length === 0) continue;

    // Marquer _synced: false par chunks de 10k
    const marked = all.map(item => ({ ...item, _synced: false, _updatedAt: item._updatedAt || Date.now() }));
    const chunkSize = 10000;
    for (let i = 0; i < marked.length; i += chunkSize) {
      await dbBulkPut(s, marked.slice(i, i + chunkSize));
    }
    totalMarked += all.length;
    console.log(`[Flash] ✅ ${s}: ${all.length} items marqués pour sync`);
  }

  console.log(`[Flash] 🚀 ${totalMarked} items au total, lancement du push...`);
  // isManual=true impératif ici : forceSyncAll() est déclenché par une action
  // humaine délibérée ("Réparer la synchro"). Sans ce flag, NM.requestSync()
  // abandonne EN SILENCE si son état interne est OFFLINE/RETRYING au moment
  // exact de l'appel (ex: état transitoire après un signal matériel de
  // connexion, navigator.onLine pourtant à true) — aucune requête réseau
  // n'est jamais tentée, sans la moindre erreur nulle part (pas même dans le
  // correctif précédent de visibilité d'erreur, puisqu'on n'atteint jamais
  // _internalSyncToSupabase). isManual=true fait exactement ce qu'un bouton
  // "réparer" doit faire : forcer une tentative de reconnexion/sync au lieu
  // de respecter un abandon automatique pensé pour la synchro silencieuse.
  return syncToSupabase(true);
}

/**
 * AUTO-BACKUP : Sauvegarde automatique locale (localStorage) et périodique
 * - Backup silencieux dans localStorage toutes les 30 minutes
 * - Structure : pharma_backup_<date> = JSON de toutes les données
 */
// La copie volumineuse reste locale au navigateur. L'export JSON reste indispensable.
async function localSnapshot(key, value) {
  const database = await new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME + '_backups', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('copies');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = database.transaction('copies', value ? 'readwrite' : 'readonly', { durability: 'strict' });
      const copies = tx.objectStore('copies');
      const req = value ? copies.put(value, key) : copies.get(key);
      tx.oncomplete = () => resolve(req.result);
      tx.onabort = () => reject(tx.error || new Error('Copie locale impossible.'));
    });
  } finally { database.close(); }
}

// Empreinte du contenu JSON par blocs pour éviter une seconde copie du grand historique.
// Elle détecte une copie tronquée ou modifiée, sans certifier l'auteur du fichier.
async function backupFingerprint(data) {
  const bytes = new TextEncoder();
  const hash = async value => {
    const raw = await crypto.subtle.digest('SHA-256', bytes.encode(JSON.stringify(value)));
    return Array.from(new Uint8Array(raw),b=>b.toString(16).padStart(2,'0')).join('');
  };
  const manifest = [];
  for (const name of Object.keys(data).sort()) {
    const items = data[name];
    if (!Array.isArray(items)) throw new Error('Table de sauvegarde invalide.');
    const sums = [];
    for (let i=0; i<items.length; i+=4096) sums.push(await hash(items.slice(i,i+4096)));
    manifest.push([name,items.length,sums]);
  }
  return hash(manifest);
}

async function buildBackup() {
  const stores = [
    'products', 'lots', 'stock', 'movements', 'suppliers', 'purchaseOrders',
    'sales', 'saleItems', 'patients', 'prescriptions', 'alerts',
    'cashRegister', 'auditLog', 'users', 'settings', 'returns', 'prep_transfers', 'invoices',
    'inventories', 'inventoryAdjustments', 'syncQueue'
  ];

  const backup = {
    version: window.APP_VERSION || '9.4.1',
    exportedAt: new Date().toISOString(),
    exportedBy: AppState.currentUser?.name || 'Système',
    pharmacy: null,
    data: {}
  };

  backup.data = await readSnapshot(stores);

  // Récupérer le nom de la pharmacie pour le backup
  const settings = backup.data.settings || [];
  backup.pharmacy = settings.find(s => s.key === 'pharmacy_name')?.value || 'OrdiveX';
  if (globalThis.crypto?.subtle) {
    backup.format = 'ordivex-sha256-v1';
    backup.checksum = await backupFingerprint(backup.data);
  }
  return backup;
}

async function autoBackupToStorage() {
  try {
    const backup = await buildBackup();
    const settings = backup.data.settings;
    saveLoginBackup(backup.data);
    // Le succès de localStorage.setItem ne garantit pas la persistance après
    // un arrêt brutal de Chrome. Attendre la transaction stricte, même si le
    // fichier est assez petit pour conserver aussi les sept copies quotidiennes.
    let committed = false;
    try {
      await localSnapshot('latest/' + accountScope(settings), backup);
      committed = true;
    } catch (error) {
      console.warn('[Backup] Écriture durable impossible', error.name);
      window.UI?.toast?.('Sauvegarde durable impossible. Exportez une copie sur un autre support.', 'error', 9000);
    }
    try {
      const key = 'pharma_auto_backup_' + backup.exportedAt.slice(0, 10);
      const json = JSON.stringify(backup);
      if (json.length <= 4 * 1024 * 1024) {
        localStorage.setItem(key, json);
        Object.keys(localStorage).filter(k => k.startsWith('pharma_auto_backup_'))
          .sort().reverse().slice(7).forEach(k => localStorage.removeItem(k));
      }
    } catch (_) { /* Copie quotidienne facultative. */ }
    if (committed) {
      try { localStorage.setItem('pharma_last_backup', backup.exportedAt); } catch (_) {}
    }
    return backup;
  } catch (e) {
    console.warn('[Backup] Échec backup automatique:', e);
    return null;
  }
}

/**
 * BACKUP MANUEL : Télécharge un fichier JSON complet (déclenché par bouton)
 */
async function doBackup() {
  return downloadBackup(await autoBackupToStorage());
}

async function downloadBackup(backup) {
  try {
    if (!backup) throw new Error('Échec de la génération du backup');

    const json = JSON.stringify(backup, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const dateStr = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    a.href = url;
    a.download = `OrdiveX_backup_${dateStr}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    if (window.UI) UI.toast('Sauvegarde téléchargée avec succès', 'success');
    writeAudit('BACKUP_DOWNLOADED', 'system', null, { filename: a.download, size: json.length });
    return true;
  } catch (e) {
    console.error('[Backup] Erreur export manuel:', e);
    if (window.UI) UI.toast('Erreur lors de la sauvegarde : ' + e.message, 'error');
    return false;
  }
}

/**
 * DÉMARRAGE AUTO-BACKUP : Lance le backup automatique périodique
 * Appelé une fois au démarrage de l'app
 */
function startAutoBackup() {
  // Helper : exécuter en arrière-plan quand le navigateur est libre
  var _idle = typeof requestIdleCallback === 'function'
    ? function (fn) { requestIdleCallback(fn, { timeout: 5000 }); }
    : function (fn) { setTimeout(fn, 100); };

  // Backup initial au démarrage (après 60s pour laisser le pull finir d'abord)
  setTimeout(function () {
    _idle(function () { autoBackupToStorage(); });
  }, 60000);

  // Backup toutes les 30 minutes — toujours en idle
  setInterval(function () {
    _idle(function () {
      autoBackupToStorage();
      if (AppState.isOnline) {
        syncToSupabase().catch(function () { });
      }
    });
  }, 30 * 60 * 1000);

  // Demarrer la file d attente persistante (OperationQueue)
  if (window.OperationQueue && typeof window.OperationQueue.start === 'function') {
    window.OperationQueue.start();
  } else {
    // Retry apres chargement complet si queue.js pas encore charge
    window.addEventListener('load', function() {
      if (window.OperationQueue) window.OperationQueue.start();
    });
  }

  console.log('[Backup] Auto-backup demarre (toutes les 30 min)');
}

let _autoPullTimer = null;
let _pullFailCount = 0;
/**
 * AUTO-PULL : Synchronisation cloud → local automatique
 * - Utilise des callbacks purs (pas d'async/await) pour éviter
 *   l'accumulation de traces asynchrones dans Chrome DevTools
 * - Après 2 échecs consécutifs → silence total pendant 5 min
 * - Reset instantané dès qu'un pull réussit ou que 'online' se déclenche
 */
function startAutoPull() {
  console.log('[NM] Auto-pull géré par le central NetworkManager');
  
  // Exposer les fonctions attendues par les autres composants
  window._triggerAutoPull = function() {
    if (window.NM && typeof window.NM.requestPull === 'function') {
      window.NM.requestPull();
    }
  };
}

// Lire une image cohérente. Une transaction avortée ne signifie jamais « base vide ».
async function readSnapshot(names) {
  const database = db || await initDB();
  return new Promise((resolve, reject) => {
    const tx = database.transaction(names, 'readonly');
    const result = {};
    tx.onabort = () => reject(tx.error || new Error('Lecture locale interrompue.'));
    tx.oncomplete = () => resolve(result);
    for (const name of names) {
      const req = tx.objectStore(name).getAll();
      req.onsuccess = () => { result[name] = req.result; };
    }
  });
}

function settingsProject(settings) {
  return String(settings.find(s => s.key === 'supabase_url')?.value || '').trim().replace(/\/+$/, '');
}

function accountScope(settings) {
  const name = String(settings.find(s => s.key === 'pharmacy_name')?.value || '').trim();
  return settingsProject(settings) || (name && 'local/' + name);
}

function saveLoginBackup({ users, settings }) {
  const scope = accountScope(settings);
  if (!scope || !users.length) return;
  try {
    localStorage.setItem('pharma_users_backup', JSON.stringify({ scope, users, savedAt: Date.now() }));
  } catch (_) { console.warn('[Backup] Copie locale des comptes impossible.'); }
}

// Ajout uniquement quand la source et la pharmacie correspondent encore.
// Aucun droit global temporaire, aucune écriture de mot de passe vers le cloud.
function restoreAccounts(scope, rows, emptyOnly) {
  if (!scope || !rows.length) return 0;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['users', 'settings', 'syncQueue'], 'readwrite', { durability: 'strict' });
    const users = tx.objectStore('users');
    const settings = tx.objectStore('settings').getAll();
    const current = users.getAll();
    const queue = tx.objectStore('syncQueue').index('status').getAll('pending');
    let count = 0;
    tx.onabort = () => reject(tx.error || new Error('Récupération des comptes interrompue.'));
    tx.oncomplete = () => { _invalidateCache('users'); resolve(count); };
    queue.onsuccess = () => {
      if (accountScope(settings.result) !== scope || (emptyOnly && current.result.length)) return;
      for (const row of rows) {
        if (!row?.id || !row.username || !row.role || row.password == null ||
            queue.result.some(t => t.type === 'delete' && t.storeName === 'users' && t.recordId === row.id) ||
            current.result.some(u => u.id === row.id || String(u.username).toLowerCase() === String(row.username).toLowerCase())) continue;
        users.add({ ...row, password: String(row.password), _updatedAt: row._updatedAt ?? row.updatedAt,
          _synced: emptyOnly ? row._synced !== false : true });
        count++;
      }
    };
  });
}

async function _recoverUsersFromLocalBackup() {
  const { users, settings } = await readSnapshot(['users', 'settings']);
  if (users.length) return 0;
  let saved;
  try { saved = JSON.parse(localStorage.getItem('pharma_users_backup')); } catch (_) { return 0; }
  const scope = accountScope(settings);
  if (!scope || saved?.scope !== scope || !Array.isArray(saved.users)) return 0;
  return restoreAccounts(scope, saved.users, true);
}

// Une session de caisse validée appartient au client et au compte courants.
let employeeGrant = null;
let deferredEmployee = null;

// Le PIN est fourni par le clavier au terme de la connexion locale. La reprise
// ne relit aucun identifiant dans une sauvegarde ou dans un autre projet.
function completeEmployeeLogin(user, scope, pin) {
  if (!user || user !== AppState.currentUser) return;
  deferredEmployee = null;
  if (employeeGrant?.id === user.id) employeeGrant.user = user;
  else if (scope) deferredEmployee = { user, scope, pin };
}

async function resumeEmployeeLogin(remote, status, pending) {
  if (!pending.request) {
    pending.request = (async () => {
      const { user, scope, pin } = pending;
      const username = user.username.trim().toLowerCase();
      try {
        const result = await verifyEmployee(remote, status, scope, username, { password:user.password, pin }, pending);
        if (result && pending === deferredEmployee && user === AppState.currentUser) {
          deferredEmployee = null;
          employeeGrant.user = user;
          await window.Auth?.loadPermissions?.();
        }
      } catch (err) {
        // Un refus définitif requiert une nouvelle connexion. Seule une panne
        // de transport permet une nouvelle tentative automatique.
        if (pending === deferredEmployee) deferredEmployee = null;
      } finally {
        pending.request = null;
      }
    })();
  }
  return pending.request;
}

function loginFailure(code) {
  const error = new Error('Connexion du compte interrompue.');
  error.loginCode = code;
  return error;
}

async function endEmployeeAccess() {
  deferredEmployee = null;
  const grant = employeeGrant;
  employeeGrant = null;
  await revokeEmployeeGrant(grant);
}

async function revokeEmployeeGrant(grant) {
  if (!grant || !navigator.onLine) return;
  try {
    await _withTimeout(grant.client.rpc('ordivex_employee_logout', {p_login_id:grant.loginId}), 3000);
  } catch (_) { /* La session serveur a aussi une date limite. */ }
}

function cacheVerifiedEmployee(scope, account, pin, permissions) {
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(['settings','users','syncQueue'],'readwrite',{durability:'strict'});
    const settings=tx.objectStore('settings'), users=tx.objectStore('users');
    const config=settings.getAll(), local=users.getAll();
    const pending=tx.objectStore('syncQueue').index('status').getAll('pending');
    let failure;
    tx.onabort=()=>reject(failure || tx.error || loginFailure('local_storage'));
    tx.oncomplete=()=>{
      _invalidateCache('users');
      _invalidateCache('settings');
      invalidateLoginBackup();
      resolve();
    };
    pending.onsuccess=()=>{
      const name=account.username.trim().toLowerCase();
      const same=local.result.find(u=>u.id===account.id);
      const clash=local.result.some(u=>u.id!==account.id && String(u.username).trim().toLowerCase()===name);
      const pinKey='pin_user_'+account.id;
      const oldPin=config.result.find(s=>s.key===pinKey);
      const permissionsKey='user_permissions_'+account.id;
      const previous=config.result.find(s=>s.key===permissionsKey);
      if (settingsProject(config.result)!==scope || clash ||
          (same && same._synced===false) ||
          (pin && oldPin?._synced===false && oldPin.value!==pin) ||
          (previous?._synced===false && previous.value!==permissions) ||
          pending.result.some(t=>t.type==='delete' && (
            (t.storeName==='users' && t.recordId===account.id) ||
            (t.storeName==='settings' && [pinKey,permissionsKey].includes(t.recordId))))) {
        failure=loginFailure('account_conflict');
        tx.abort();
        return;
      }
      users.put({...same,...account});
      if (pin && oldPin?._synced!==false) settings.put({key:pinKey,value:pin,_synced:true});
      if (previous?._synced!==false) {
        if (permissions!=null) settings.put({key:permissionsKey,value:permissions,_synced:true});
        else if (previous) settings.delete(permissionsKey);
      }
    };
  });
}

// Un refus explicite du serveur ne doit jamais être remplacé par un ancien
// mot de passe local. La connexion hors ligne reste disponible en cas de coupure.
async function employeeLogin(scope, username, proof) {
  let timer, remote;
  try {
    remote=await Promise.race([getSupabaseClient(),new Promise(resolve=>{
      timer=setTimeout(()=>resolve(null),4500);
    })]);
  } finally { clearTimeout(timer); }
  if (!remote) return null;
  const status=await terminalStatus(remote);
  if (!status.enforced || !status.employeeLogin || status.registered) {
    proof.scope=null;
    return null;
  }
  return verifyEmployee(remote,status,scope,username,proof);
}

async function verifyEmployee(remote,status,scope,username,proof,pending) {
  if (!/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(scope) ||
      String(remote.supabaseUrl||'').replace(/\/+$/,'')!==scope) {
    throw loginFailure('employee_service');
  }
  const {data,error}=await _withTimeout(remote.rpc('ordivex_employee_login',{
    p_username:username,p_password:proof.password,p_pin:proof.pin || null
  }),8000);
  if (error) {
    if (error.code==='TIMEOUT' || /failed to fetch|networkerror|load failed/i.test(error.message||'')) return null;
    throw loginFailure('employee_service');
  }
  if (data?.status!=='ok') {
    const reason={pin_required:'pin_required',denied:'invalid_credentials',limited:'rate_limited'}[data?.status];
    throw loginFailure(reason||'employee_service');
  }
  const row=data.account;
  if (!data.loginId || !Number.isSafeInteger(row?.id) || row.active!==true || !row.role ||
      typeof row.username!=='string' || row.username.trim().toLowerCase()!==username ||
      (data.pinVerified && !proof.pin)) throw loginFailure('employee_service');
  const account={...row,password:proof.password,_synced:true,_updatedAt:row.updatedAt};
  const grant={client:remote,uid:status.uid,loginId:data.loginId,id:row.id};
  const stale=()=>pending && (pending!==deferredEmployee || pending.user!==AppState.currentUser ||
    pending.user.id!==row.id || pending.user.role!==row.role);
  try {
    if (stale()) throw loginFailure('account_conflict');
    await cacheVerifiedEmployee(scope,account,data.pinVerified?proof.pin:null,data.permissions);
    if (stale()) throw loginFailure('account_conflict');
  } catch (err) {
    await revokeEmployeeGrant(grant);
    throw err.loginCode ? err : loginFailure('local_storage');
  }
  employeeGrant=grant;
  proof.pinVerified=data.pinVerified===true;
  proof.employee=true;
  return [account];
}

async function loginUsers(username, proof) {
  let state;
  try {
    state = await readSnapshot(['users', 'settings']);
  } catch (error) {
    if (error.name !== 'InvalidStateError') throw error;
    db = null;
    state = await readSnapshot(['users', 'settings']);
  }
  const scope = accountScope(state.settings);
  const matches = row => String(row.username || '').trim().toLowerCase() === username;
  let authoritative = false;
  if (proof) proof.scope=scope && !scope.startsWith('local/') ? scope : null;
  if (proof?.scope && navigator.onLine) {
    try {
      const verified=await employeeLogin(scope,username,proof);
      if (verified) return verified;
    } catch (err) {
      if (err.loginCode) throw err;
      // Le réseau peut disparaître avant le diagnostic du poste.
      if (!state.users.some(matches)) throw loginFailure('employee_service');
    }
  }
  if (!state.users.some(matches) && navigator.onLine && scope && !scope.startsWith('local/')) {
    // Ne pas attendre les produits et l'historique au démarrage du poste.
    let timer, reply;
    try {
      const query = async () => {
        const sb = await getSupabaseClient();
        if (!sb) return;
        await _checkSyncAccess(sb);
        const pattern = username.replace(/[\\%_]/g, '\\$&');
        return _withTimeout(sb.from('app_users').select('*').ilike('username', pattern).limit(2), 5000);
      };
      reply = await Promise.race([query(), new Promise(resolve => { timer = setTimeout(resolve, 6500); })]);
    } catch (_) { /* connexion intermittente */ } finally { clearTimeout(timer); }
    if (!reply?.error && Array.isArray(reply?.data)) {
      authoritative = true;
      if (reply.data.length === 1 && matches(reply.data[0])) await restoreAccounts(scope, reply.data, false);
    }
  }
  if (!authoritative && !state.users.length) await _recoverUsersFromLocalBackup();
  if (!state.users.some(matches)) state = await readSnapshot(['users', 'settings']);
  if (state.users.some(matches)) saveLoginBackup(state);
  return state.users;
}

/**
 * RESTAURATION SÉCURISÉE "ZERO LOSS"
 * Procédure : Backup de secours auto -> Backup localStorage -> Wipe -> Restore -> Audit
 */
function validateBackupQueue(data, names) {
  const pending = (data.syncQueue || []).filter(op => op.status === 'stock_pending');
  const keys = new Set(), ids = new Set(), expected = new Map();
  const scope = settingsProject(data.settings || []);
  for (const {id, operation, project} of pending) {
    if (!/^stock:\d{16}$/.test(id) || !/^[a-f0-9]{32}$/.test(operation?.id) ||
        keys.has(id) || ids.has(operation.id) || (project || '') !== scope ||
        !Array.isArray(operation.changes) || !operation.changes.length) {
      throw new Error('File de stock invalide, dupliquée ou liée à une autre pharmacie.');
    }
    keys.add(id);
    ids.add(operation.id);
    for (const {table,row} of operation.changes) {
      if (!names.includes(table) || row?.id == null) throw new Error('Pièce en attente absente de la sauvegarde.');
      const ref = table + ':' + row.id;
      const current = expected.get(ref);
      if (!current || id > current.key) expected.set(ref,{key:id, op:operation.id, row});
    }
  }
  for (const name of names) {
    for (const row of data[name]) {
      if (!row._stockOp) continue;
      const ref = name + ':' + row.id;
      const latest = expected.get(ref);
      if (!latest || row._stockOp !== latest.op || row.productId !== latest.row.productId ||
          row.quantity !== latest.row.quantity) {
        throw new Error('Opération en attente absente ou incohérente dans la sauvegarde.');
      }
      expected.delete(ref);
    }
  }
  if (expected.size) throw new Error('La sauvegarde ne contient pas toutes les pièces des opérations en attente.');
  return pending;
}

// Un horodatage supérieur ne suffit pas à remplacer un solde existant.
// Les mouvements doivent relier les deux soldes, sans cycle ni changement de produit.
function explainsRestoredBalance(local, replacement, movements) {
  if (local.quantity === replacement.quantity) return true;
  let head = replacement.lastMovementId;
  let quantity = replacement.quantity;
  const seen = new Set();
  while (head != null && head !== local.lastMovementId) {
    const move = movements.get(head);
    if (!move || seen.has(head) || move.productId !== local.productId ||
        !Number.isSafeInteger(move.stockBefore) || move.stockBefore < 0 ||
        !Number.isSafeInteger(move.quantity) || move.stockAfter !== quantity ||
        quantity < 0 || move.stockBefore + move.quantity !== quantity) return false;
    seen.add(head);
    quantity = move.stockBefore;
    head = move.previousMovementId;
  }
  return seen.size > 0 && quantity === local.quantity && (head ?? null) === (local.lastMovementId ?? null);
}

async function restoreFromBackup(backupData) {
  if (_restoreInProgress || _syncInProgress || _isPulling) {
    throw new Error('Restauration ou synchronisation en cours. Réessayez après sa fin.');
  }
  _restoreInProgress = true;
  try {
    if (!backupData || typeof backupData !== 'object') throw new Error('Données de sauvegarde invalides.');
    const data = backupData.data || backupData;
    const required = ['products','lots','stock','movements'];
    if (!required.every(name => Array.isArray(data[name]))) throw new Error('Sauvegarde de stock incomplète.');
    if (backupData.format === 'ordivex-sha256-v1' || Object.hasOwn(backupData,'checksum')) {
      if (!globalThis.crypto?.subtle) throw new Error('Utilisez une connexion HTTPS pour vérifier cette sauvegarde.');
      if (backupData.format !== 'ordivex-sha256-v1' || backupData.checksum !== await backupFingerprint(data)) {
        throw new Error('Empreinte incorrecte. La sauvegarde a été modifiée ou le fichier est incomplet.');
      }
    }
    const names = [...required, 'suppliers', 'purchaseOrders', 'sales', 'saleItems', 'patients',
      'prescriptions', 'alerts', 'cashRegister', 'auditLog', 'settings', 'returns', 'prep_transfers',
      'invoices', 'inventories', 'inventoryAdjustments'].filter(name => Array.isArray(data[name]));
    const operations = validateBackupQueue(data, names);
    const protectedStores = [...required, 'sales','saleItems','returns','invoices','purchaseOrders',
      'cashRegister','inventories','inventoryAdjustments'].filter(name => names.includes(name));
    const movements = new Map(data.movements.map(row => [row.id,row]));
    const database = db || await initDB();
    // Sauvegarde de secours distincte. Ne jamais écraser la dernière copie
    // automatique par l'état vide du poste en cours de récupération.
    const emergencyBackup = await buildBackup();
    const scope = accountScope(emergencyBackup.data.settings);
    const attachingProject = !scope && !!settingsProject(data.settings || []);
    if (scope && scope !== accountScope(data.settings || [])) {
      throw new Error('Cette sauvegarde ne correspond pas à la pharmacie du poste.');
    }
    await localSnapshot('emergency/' + scope, emergencyBackup);
    if (!await downloadBackup(emergencyBackup)) throw new Error('Sauvegarde de sécurité impossible. Restauration annulée.');
    // L'effacement, la vérification et la réinsertion réussissent ensemble.
    await new Promise((resolve, reject) => {
      const tx = database.transaction([...new Set([...names, 'settings', 'syncQueue'])], 'readwrite', { durability: 'strict' });
      let error;
      tx.oncomplete = resolve;
      tx.onabort = () => reject(error || tx.error || new Error('Restauration interrompue.'));
      // Une autre fenêtre peut avoir configuré le poste pendant le téléchargement
      // de secours. Recontrôler sous le même verrou que le stock et la file.
      const currentSettings = tx.objectStore('settings').getAll();
      currentSettings.onsuccess = () => {
        if (accountScope(currentSettings.result) !== scope) {
          error = new Error('La pharmacie de cette caisse a changé. Restauration annulée.');
          tx.abort();
        }
      };
      const queue = tx.objectStore('syncQueue');
      const queued = queue.index('status').getAll('stock_pending');
      queued.onsuccess = () => {
        const identity = op => JSON.stringify([op.project || '', op.operation]);
        const incoming = new Map(operations.map(op => [op.id, identity(op)]));
        if (queued.result.some(op => incoming.get(op.id) !== identity(op))) {
          error = new Error('Des opérations locales en attente seraient perdues ou réaffectées.');
          tx.abort();
          return;
        }
        for (const op of operations) queue.put(op);
      };
      let remaining = protectedStores.length;
      for (const name of protectedStores) {
        const request = tx.objectStore(name).getAll();
        request.onsuccess = () => {
          try {
            if (attachingProject && request.result.length) {
              throw new Error('Cette caisse contient des données sans projet associé. Restaurez le projet sur un profil vide.');
            }
            const incoming = name === 'movements' ? movements : new Map(data[name].map(row => [row.id,row]));
            if (incoming.size !== data[name].length) throw new Error('Identifiant en double dans la sauvegarde.');
            for (const local of request.result) {
              const replacement = incoming.get(local.id);
              if (!replacement || StockLedger.version(local) > StockLedger.version(replacement) ||
                  local.productId !== replacement.productId ||
                  local.saleId !== replacement.saleId ||
                  (StockLedger.version(local) === StockLedger.version(replacement) && local.quantity !== replacement.quantity) ||
                  (name === 'stock' && !explainsRestoredBalance(local,replacement,movements))) {
                throw new Error('La sauvegarde remplacerait des données de stock absentes, contradictoires ou plus récentes sur ce poste.');
              }
            }
            if (--remaining) return;
            for (const table of names) {
              const target = tx.objectStore(table);
              target.clear();
              // Une sauvegarde ancienne du même projet peut contenir une clé expirée.
              // Conserver la configuration courante quand elle est complète.
              let items = data[table];
              if (table === 'settings' && settingsProject(currentSettings.result) &&
                  currentSettings.result.some(s => s.key === 'supabase_key' && s.value)) {
                const connection = s => s.key === 'supabase_url' || s.key === 'supabase_key';
                items = [...items.filter(s => !connection(s)), ...currentSettings.result.filter(connection)];
              }
              for (const item of items) target.add({ ...item,
                _synced: item._stockOp ? false : item._synced !== false,
                _updatedAt: item._updatedAt || item.updatedAt || Date.now() });
            }
          } catch (err) { error = err; tx.abort(); }
        };
      }
    });
    names.forEach(_invalidateCache);
    _invalidateCache('syncQueue');
    localStorage.removeItem('pharma_last_pull_ts');

    // 6. PHASE D'AUDIT ET FINALISATION
    console.log('[Restore] ✅ Restauration terminée avec succès.');
    await writeAudit('RESTORE_ZERO_LOSS', 'system', null, {
      timestamp: Date.now(),
      version: backupData.version || 'unknown'
    });

    return { success: true };
  } catch (e) {
    console.error('[Restore] Restauration interrompue', e);
    throw e;
  } finally {
    _restoreInProgress = false;
  }
}

function resetSupabaseClient() {
  if (_supabaseInstance) {
    try { _supabaseInstance.auth?.stopAutoRefresh?.(); } catch (e) { }
    try { _supabaseInstance.realtime?.disconnect?.(); } catch (e) { }
    try { if (_realtimeSubscription) { _supabaseInstance.removeChannel(_realtimeSubscription).catch(() => { }); _realtimeSubscription = null; } } catch (e) { }
    try { if (_broadcastChannel) { _supabaseInstance.removeChannel(_broadcastChannel).catch(() => { }); _broadcastChannel = null; } } catch (e) { }
  }
  // NE PAS mettre _supabaseInstance = null — cela provoque des recréations multiples
  // (Multiple GoTrueClient) à chaque tentative de reconnexion.
}

// (Error silencer déplacé en haut du fichier pour intercepter dès le chargement)

window.addEventListener('error', function (event) {
  var msg = event.message || '';
  if (msg.indexOf('ERR_INTERNET') !== -1 || msg.indexOf('Failed to fetch') !== -1 || msg.indexOf('NetworkError') !== -1 || msg.indexOf('net::ERR_') !== -1) return;
  // Ne pas afficher de toast pour les erreurs de scripts externes (CDN/Supabase)
  if (event.filename && (event.filename.indexOf('supabase') !== -1 || (!event.filename.includes(location.hostname) && !event.filename.includes('localhost')))) return;
  if (window.UI && UI.toast) {
    UI.toast('Erreur système détectée — L\'application continue de fonctionner', 'warning', 3000);
  }
});

window.addEventListener('unhandledrejection', function (event) {
  var msg = String(event.reason?.message || event.reason || '');
  // Silencer TOUTES les erreurs réseau, auth, et ServiceWorker — comportement normal en PWA offline
  var noisePatterns = [
    'ERR_INTERNET', 'Failed to fetch', 'NetworkError', 'net::ERR_',
    'refresh_token', 'ServiceWorker', 'service worker', 'An unknown error',
    'AuthRetryable', 'Lock', 'AuthSessionMissing', 'Auth session missing',
    'Unauthorized', '401', '400', 'Bad Request', 'CORS', 'AbortError',
    'Load failed', 'The user aborted', 'CHANNEL_ERROR', 'WebSocket',
    'signInAnonymously', 'Failed to decode'
  ];
  for (var i = 0; i < noisePatterns.length; i++) {
    if (msg.indexOf(noisePatterns[i]) !== -1) { event.preventDefault(); return; }
  }
  event.preventDefault();
});

// Protection IndexedDB — reconnexion automatique si la connexion est perdue
if (typeof indexedDB !== 'undefined') {
  const _origTransaction = IDBDatabase.prototype.transaction;
  // On ne surcharge pas pour garder la stabilité, mais on surveille
  window.addEventListener('beforeunload', () => {
    if (db) { try { db.close(); } catch (e) { } }
  });
}

// La gestion de connectivité est centralisée et gérée par NetworkManager.
// Plus de listeners online/offline ou d'écriture brute sur le Service Worker ici.

// ── Vérification du stockage disponible (Lot 2 hardening — F32) ──
// Utilisé avant un import volumineux (CSV produits/patients) pour avertir
// PRÉVENTIVEMENT plutôt que de découvrir un QuotaExceededError en cours de
// route, lot après lot. Best-effort : navigator.storage.estimate() n'est
// pas disponible sur tous les navigateurs (ex: Safari ancien) — dans ce cas
// on renvoie simplement "inconnu", jamais une fausse alerte.
async function checkStorageHealth() {
  try {
    if (!navigator.storage || typeof navigator.storage.estimate !== 'function') {
      return { available: false, percentUsed: null, usageMB: null, quotaMB: null };
    }
    const { usage, quota } = await navigator.storage.estimate();
    // Fiabilisation (signalé par l'utilisateur) : arrondir ici à l'entier
    // faisait afficher "0%" en PERMANENCE, quelle que soit la croissance
    // réelle des données. Sur desktop, navigator.storage.estimate() rapporte
    // souvent un quota proche de l'espace disque libre (dizaines de Go) —
    // même après des mois d'usage réel, un usage de quelques dizaines/
    // centaines de Mo reste largement sous 0.5% du quota et
    // Math.round(...) l'écrase systématiquement à 0. On garde ici la valeur
    // PRÉCISE (non arrondie) ; c'est à l'affichage de décider la précision
    // (voir UI.formatPercent, js/ui.js).
    const percentUsed = quota > 0 ? (usage / quota) * 100 : null;
    return {
      available: true,
      percentUsed,
      usageMB: Math.round((usage || 0) / 1048576),
      quotaMB: Math.round((quota || 0) / 1048576)
    };
  } catch (e) {
    return { available: false, percentUsed: null, usageMB: null, quotaMB: null };
  }
}

const _DBExports = { initDB, configureSupabase, loginUsers, completeEmployeeLogin, endEmployeeAccess, terminalStatus, readSnapshot, dbAdd, dbPut, dbBulkPut, dbTransactionBulk, dbGet, dbGetAll, dbGetRecent, dbGetByKey, dbSearchProducts, dbCountProducts, dbDelete, dbCount, dbStockValue, writeAudit, seedDemoData, syncToSupabase, pullFromSupabase, _internalSyncToSupabase, _internalPullFromSupabase, resetSupabaseClient, forceSyncAll, trackInstallation, getSupabaseClient, STORES, AppState, doBackup, startAutoBackup, startAutoPull, autoBackupToStorage, restoreFromBackup, _recoverUsersFromLocalBackup, _generateSyncSafeId, detectOrphanSales, checkStorageHealth, refreshPendingBanner };
Object.defineProperty(_DBExports, '_isPulling', { get: () => _isPulling });
Object.defineProperty(_DBExports, '_isSystemOp', { get: () => _isSystemOp, set: (v) => { _isSystemOp = !!v; } });
// Lot 6 hardening : expose la dernière erreur IndexedDB classifiée (voir
// _reportIDBError plus haut) au module Diagnostic du poste.
Object.defineProperty(_DBExports, '_lastIDBError', { get: () => _lastIDBError });
window.DB = _DBExports;
