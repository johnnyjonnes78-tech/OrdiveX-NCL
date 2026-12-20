// node tests/stock-restore.cjs <export.json> <URL du projet attendu>
// node tests/stock-restore.cjs <export.json> --local-sales
// Ce second mode contrôle les sept tables d'une caisse locale avec des ventes
// en attente. Aucun nom, compte, paramètre ou texte libre n'est transmis.
const http = require('node:http');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const browser = [process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/chromium', '/usr/bin/google-chrome'].find(p => p && fs.existsSync(p));
if (!browser) throw new Error('Définissez CHROME_PATH.');
const root = path.resolve(__dirname, '..');
const token = '/' + require('node:crypto').randomUUID() + '/';
const expected = process.argv[3];
const localSales = expected === '--local-sales';
if (!localSales && !/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(expected)) throw Error('URL du projet requise');
const names = ['products', 'stock', 'lots', 'movements'];
function localExtract(backup) {
  const {data,format,checksum} = backup;
  const hash = x => require('node:crypto').createHash('sha256').update(JSON.stringify(x)).digest('hex');
  const manifest = Object.keys(data).sort().map(name => {
    const items=data[name], chunks=[];
    if (!Array.isArray(items)) throw Error('Format incorrect');
    for (let i=0;i<items.length;i+=4096) chunks.push(hash(items.slice(i,i+4096)));
    return [name,items.length,chunks];
  });
  if (format!=='ordivex-sha256-v1' || hash(manifest)!==checksum ||
      data.settings.some(s=>['supabase_url','supabase_key'].includes(s.key) && s.value)) {
    throw Error('Empreinte incorrecte ou export non local');
  }
  const tables=[...names,'sales','saleItems'];
  const fields=['id','productId','saleId','lotId','quantity','initialQuantity','status','location',
    'lastMovementId','previousMovementId','stockBefore','stockAfter','stockUnitFactor',
    '_stockOp','_synced','_stockConflict','_updatedAt','updatedAt'];
  function project(row) {
    const item=Object.fromEntries(fields.filter(k=>Object.hasOwn(row,k)).map(k=>[k,row[k]]));
    if (row.lotAllocations) item.lotAllocations=row.lotAllocations.map(({lotId,quantity})=>({lotId,quantity}));
    return item;
  }
  const records=Object.fromEntries(tables.map(name=>[name,data[name].map(project)]));
  // Les anciennes tâches de synchronisation terminées ne sont pas rejouées.
  const queue=data.syncQueue.filter(q=>!(q.status==='done' && q.type==='SYNC_STORE'));
  records.syncQueue=queue.map(({id,project:target,status,createdAt,operation})=>{
    if (target || status!=='stock_pending' || !operation.changes.some(c=>c.table==='sales')) {
      throw Error('Ce test attend uniquement des ventes locales en file.');
    }
    const changes=operation.changes.map(({table,row,base})=>{
      if (!tables.includes(table)) throw Error('Table hors du contrôle des ventes.');
      return {table,row:project(row),base:base ? project(base) : null};
    });
    return {id,status,createdAt,project:'',operation:{id:operation.id,changes}};
  });
  return JSON.stringify(records);
}

function extractStock() {
  const backup = JSON.parse(fs.readFileSync(process.argv[2], 'utf8').replace(/^\uFEFF/, ''));
  if (localSales) return localExtract(backup);
  const data = backup.data || backup;
  const url = Array.isArray(data.settings) ? data.settings.find(x => x.key === 'supabase_url')?.value : data.settings?.supabase_url;
  if (String(url).trim().replace(/\/+$/, '') !== expected) throw Error('Projet différent ou non identifié');
  if (!names.every(k => Array.isArray(data[k])) || data.syncQueue?.some(x => x.status === 'stock_pending')) {
    throw Error('Export incomplet ou avec opérations en attente. Utiliser le test de reprise complet.');
  }
  return JSON.stringify(Object.fromEntries(names.map(k => [k, data[k]])));
}
const input = extractStock();

async function verify() {
  HTMLAnchorElement.prototype.click = () => {};
  window.NM = { isOnline:()=>false, notifyMutation(){}, requestSync(){} };
  let phase = 'init';
  try {
    await DB.initDB();
    DB.AppState._confirmedOffline = true;
    DB.AppState.currentUser = {id:1, role:'admin'};
    const data = await (await fetch('stock')).json();
    const tables = Object.keys(data);
    const verifySnapshot = async () => {
      const after = await DB.readSnapshot(tables);
      for (const name of tables) {
        const byId = new Map(after[name].map(row => [row.id, row]));
        if (byId.size !== data[name].length) throw Error();
        for (const row of data[name]) {
          const copy = byId.get(row.id);
          if (!copy || Object.keys(row).some(key => !['_synced','_updatedAt'].includes(key) &&
              JSON.stringify(copy[key]) !== JSON.stringify(row[key]))) throw Error();
        }
      }
      return after;
    };
    phase = 'restore';
    await DB.restoreFromBackup({data});
    if (data.syncQueue) {
      phase = 'secondRestore';
      await verifySnapshot();
      await DB.restoreFromBackup({data});
    }
    phase = 'compare';
    const after = await verifySnapshot();
    const ids = new Set(after.products.map(p => p.id));
    const missing = after.stock.filter(s => !ids.has(s.productId));
    const quantity = missing.reduce((n,s) => n + s.quantity, 0);
    phase = 'diagnostic';
    const isolated = StockLedger.unlinked(after.products,after.stock,after.lots);
    const fromSummary = isolated.reduce((n,r)=>n + r.units,0);
    if (fromSummary !== quantity || isolated.reduce((n,r)=>n + r.balances,0) !== missing.length) throw Error();
    const classify = StockLedger.stockIndex(after.stock, after.lots);
    const active = after.products.filter(p=>p.status !== 'inactive').map(classify);
    const confirmed = active.filter(r=>r.confirmedZero).length;
    const uninitialized = active.filter(r=>r.uninitialized).length;
    const mismatch = active.filter(r=>r.stockMismatch).length;
    if (active.filter(r=>r.matchesRupture).length !== confirmed + uninitialized) throw Error();
    let local;
    if (data.syncQueue) {
      const report=await StockSync.inspectLocal();
      if (report.pending!==data.syncQueue.length || report.pendingWithoutProject!==report.pending ||
          report.invalidHead || report.invalidHistory || report.mismatch || report.conflicts ||
          report.unlinked || report.unlinkedMovements || report.missingLots) throw Error();
      local={pending:report.pending, noOperation:report.noOperation,
        units:after.stock.reduce((n,s)=>n+s.quantity,0),
        net:after.movements.reduce((n,m)=>n+m.quantity,0)};
    }
    const removed = data.stock.find(s => s.quantity > 0 && !s._stockOp);
    if (!removed) throw Error();
    phase = 'rejectLoss';
    const truncated = {...data, stock:data.stock.filter(s => s !== removed)};
    let rejected = false;
    try { await DB.restoreFromBackup({data:truncated}); }
    catch (error) { rejected = error.message.includes('remplacerait'); }
    if (!rejected) throw Error();
    phase = 'compareAfterAbort';
    await verifySnapshot();
    const counts = Object.fromEntries(tables.map(k => [k, after[k].length]));
    await fetch('results', {method:'POST', body:JSON.stringify({counts, missing:missing.length, quantity, confirmed, uninitialized, mismatch, rejected, local})});
  } catch {
    await fetch('results', {method:'POST', body:JSON.stringify({error:phase})});
  }
}
const scripts = ['db','stock-ledger','stock-sync'].map(n => 'js/' + n + '.js');
const html = '<!doctype html><meta charset=utf-8><body>' +
  scripts.map(src => '<script src="' + src + '"></script>').join('') + '<script>(' + verify + ')()</script>';
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ordivex-restore-'));
let child, finished = false;
const server = http.createServer((req,res) => {
  if (req.headers.host !== '127.0.0.1:' + server.address().port || !req.url.startsWith(token)) return res.writeHead(404).end();
  const route = req.url.slice(token.length);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' 'unsafe-inline'; connect-src 'self'");
  if (!route) return res.writeHead(200, {'Content-Type':'text/html;charset=utf-8'}).end(html);
  if (route === 'stock') return res.writeHead(200, {'Content-Type':'application/json'}).end(input);
  if (scripts.includes(route)) return res.writeHead(200, {'Content-Type':'application/javascript;charset=utf-8'}).end(fs.readFileSync(path.join(root,route)));
  if (route === 'results' && req.method === 'POST') {
    let data = '';
    req.on('data', chunk => { data += chunk; });
    req.on('end', () => {
      res.end();
      const result = JSON.parse(data);
      console.log(JSON.stringify(result));
      finish(result.rejected === true ? 0 : 1);
    });
    return;
  }
  res.writeHead(404).end();
});
function finish(code) {
  if (finished) return;
  finished = true;
  process.exitCode = code;
  clearTimeout(timeout);
  server.close();
  server.closeAllConnections();
  child?.kill();
}
const timeout = setTimeout(() => { console.error('Délai de test dépassé'); finish(1); }, 60000);
server.listen(0, '127.0.0.1', () => {
  child = spawn(browser, ['--headless=new', '--disable-background-networking', '--no-first-run',
    '--no-default-browser-check', '--disable-sync', '--disable-extensions', '--disable-gpu',
    '--user-data-dir=' + profile, 'http://127.0.0.1:' + server.address().port + token],
    { windowsHide: true, stdio: 'ignore' });
  child.on('exit', () => {
    if (!finished) finish(1);
    if (path.dirname(profile) === path.resolve(os.tmpdir()) && path.basename(profile).startsWith('ordivex-restore-')) {
      fs.rm(profile, {recursive:true, force:true, maxRetries:5, retryDelay:300}, err => {
        if (err) { console.warn('Profil de test conservé', profile); process.exitCode = 1; }
      });
    }
  });
});
