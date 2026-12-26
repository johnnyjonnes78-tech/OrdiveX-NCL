// node tests/stock-browser.cjs — nécessite Chrome ou Edge, aucune dépendance npm.
// Serveur sur adresse de boucle locale et profil jetable. Aucun accès à Supabase.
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
const scripts = ['db', 'stock-ledger', 'stock-sync', 'mobile-money', 'pages/pos', 'pages/stock', 'pages/products',
  'pages/sales', 'pages/returns', 'pages/suppliers', 'pages/invoices', 'pages/traceability',
  'pages/alerts-engine', 'pages/inventory'].map(p => 'js/' + p + '.js');
const crash = process.argv.includes('--restore-crash');
if (process.argv.includes('--queue')) {
  scripts.splice(3,scripts.length-3,'js/utils/queue.js','js/utils/network-manager.js','js/pages/settings.js','tests/stock-queue.js');
} else if (process.argv.includes('--employee')) {
  scripts.splice(3,scripts.length-3,'js/auth.js','js/pages/settings.js','js/pages/onboarding.js','tests/employee-browser.js');
} else if (process.argv.includes('--repair')) {
  scripts.splice(3,scripts.length-3,'js/stock-repair.js','js/ui.js','tests/stock-repair.js');
} else if (process.argv.includes('--propagation')) {
  scripts.splice(3,scripts.length-3,'tests/propagation-stock.js');
} else if (process.argv.includes('--banner')) {
  scripts.splice(3,scripts.length-3,'tests/pending-banner.js');
} else if (process.argv.includes('--nolost')) {
  scripts.splice(3,scripts.length-3,'tests/no-data-loss.js');
} else if (process.argv.includes('--cadence')) {
  scripts.splice(3,scripts.length-3,'js/utils/queue.js','js/utils/network-manager.js','tests/sync-cadence.js');
} else if (process.argv.includes('--flush')) {
  scripts.splice(3,scripts.length-3,'js/utils/queue.js','tests/stock-flush.js');
} else if (process.argv.includes('--refresh')) {
  scripts.splice(3,scripts.length-3,'js/pages/products.js','js/pages/dashboard.js','tests/refresh-ui.js');
} else if (process.argv.includes('--bulkfix')) {
  scripts.splice(3,scripts.length-3,'js/stock-bulk-fix.js','tests/stock-bulk-fix.js');
} else if (crash) scripts.push('tests/stock-restore-crash.js');
else if (process.argv.includes('--backup')) scripts.push('js/pages/settings.js','tests/stock-backup.js');
else scripts.push('tests/stock-tests.js');
const html = '<!doctype html><meta charset=utf-8><body><div id="app-content"></div><script>' +
  'window.failures=[];window.onerror=(msg,src,line)=>failures.push(msg+" "+src+":"+line);' +
  'window.Router={register(){},navigate(){},onLeave(){}};window.Auth={can(){return true}};' +
  'window.NM={notifyMutation(){},requestSync(){},isOnline(){return false}};' +
  'window.UI={toast(msg,type){if(type==="error") console.log(msg)},confirm:async()=>true,' +
  'normalizeText:s=>s,closeModal(){},showLoader(){},hideLoader(){},daysUntilExpiry:d=>d?Math.ceil((Date.parse(d)-Date.now())/86400000):null,' +
  // Bandeaux masquables : jamais masqués ici, pour que les tests voient
  // toujours le diagnostic des références sans fiche (voir js/ui.js).
  'noticeDismissed:()=>false,dismissNotice(){},noticeCloseButton:()=>""};' +
  '</script>' + scripts.map(s => '<script src="/' + s + '"></script>').join('');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ordivex-test-'));
let child;
let finished = false, restart = false, interrupted = false;
let reference; // Copie synthétique indépendante du profil Chrome interrompu.
const server = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'text/html;charset=utf-8');
  res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' 'unsafe-inline'; connect-src 'self'");
  if (req.url === '/') return res.end(html);
  if (crash && req.method==='POST' && req.headers.origin==='http://127.0.0.1:'+server.address().port) {
    if (!interrupted && req.url==='/interrupt') {
      let data='';
      req.on('data', chunk=>{data+=chunk;});
      req.on('end', ()=>{
        reference=data;
        interrupted = restart = true;
        child.kill('SIGKILL');
      });
      return;
    }
    if (interrupted && req.url==='/reference') {
      res.setHeader('Content-Type','application/json');
      return res.end(reference);
    }
  }
  if (scripts.includes(req.url.slice(1))) {
    res.setHeader('Content-Type', 'application/javascript;charset=utf-8');
    return res.end(fs.readFileSync(path.join(root, req.url.slice(1))));
  }
  if (req.url === '/results' && req.method === 'POST') {
    let data = '';
    req.on('data', c => { data += c; });
    req.on('end', () => {
      res.end();
      const result = JSON.parse(data);
      console.log(JSON.stringify(result, null, 2));
      finish(result.failures.length ? 1 : 0);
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
function launch() {
  child = spawn(browser, ['--headless=new', '--disable-background-networking', '--no-first-run',
    '--no-default-browser-check', '--disable-sync', '--disable-extensions', '--disable-gpu',
    '--user-data-dir=' + profile, 'http://127.0.0.1:' + server.address().port + (interrupted ? '/#reopen' : '/')],
    { windowsHide: true, stdio: 'ignore' });
  child.on('exit', () => {
    if (!finished && restart) {
      restart=false;
      setTimeout(()=>{ if (!finished) launch(); },700);
      return;
    }
    if (!finished) finish(1);
    if (path.dirname(profile) === path.resolve(os.tmpdir()) && path.basename(profile).startsWith('ordivex-test-')) {
      fs.rm(profile, {recursive:true, force:true, maxRetries:5, retryDelay:300}, err => {
        if (err) console.warn('Profil de test conservé', profile);
      });
    }
  });
}
server.listen(0, '127.0.0.1', launch);
