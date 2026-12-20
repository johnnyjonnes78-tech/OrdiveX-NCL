// node tests/stock-pwa.cjs. Simule le sous-dossier GitHub Pages et une origine coupée.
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
const root = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(__dirname, '..');
const scope = '/OrdiveX-NCL/';
const source = name => fs.readFileSync(path.join(root,name),'utf8');
const assets = new Set([...source('sw.js').matchAll(/'\.\/([^']*)'/g)].map(m=>m[1]));
const probe = async (checkRepair) => {
  const failures = [], passed=[];
  const sleep = ms => new Promise(r=>setTimeout(r,ms));
  const check = (state,msg) => { if (!state) throw Error(msg); passed.push(msg); };
  try {
    const registration = await navigator.serviceWorker.register('/OrdiveX-NCL/sw.js');
    for(let i=0;i<400 && registration.active?.state!=='activated';i++) await sleep(50);
    check(registration.active?.state==='activated','Installation complète du cache');
    await fetch('/cut',{method:'POST'});
    const frame = document.createElement('iframe');
    frame.src='/OrdiveX-NCL/?sb_url=https://fictive.supabase.co&sb_key=fictive';
    document.body.append(frame);
    for(let i=0;i<200 && !frame.contentDocument?.querySelector('#login-form');i++) await sleep(50);
    const app = frame.contentWindow;
    check(app.document.querySelector('#login-form'),'Lien de pharmacie hors ligne et écran de connexion');
    check(app.DB && app.Auth && app.NM && app.StockLedger,'Modules locaux présents');
    app.DB.AppState._confirmedOffline=true;
    const diagnostic = app.document.getElementById('terminal-check');
    await app.showTerminalStatus(diagnostic);
    check(!diagnostic.disabled && app.document.getElementById('terminal-status').textContent.includes('sans effacer'),
      'Diagnostic de poste hors ligne sans bloquer la connexion locale');
    check(!app.location.search,'Paramètres du lien retirés');
    const icon=await frame.contentWindow.fetch('./icon.png');
    const signature=new Uint8Array(await icon.arrayBuffer()).slice(0,8).join(',');
    check(icon.ok && signature==='137,80,78,71,13,10,26,10','Icône disponible hors ligne');
    const names = await caches.keys();
    for (const name of names) {
      const cache=await caches.open(name);
      check(!(await cache.keys()).some(k=>k.url.includes('sb_key=')),'Aucun lien de configuration en cache');
    }
    await app.DB.dbPut('settings',{key:'pharmacy_name',value:'TEST'});
    const database=await app.DB.initDB();
    await new Promise((ok,fail)=>{
      const tx=database.transaction('users','readwrite');
      tx.objectStore('users').add({id:1,username:'demo',role:'admin',active:true,password:'fictif'});
      tx.oncomplete=ok;
      tx.onabort=()=>fail(tx.error);
    });
    if (checkRepair) {
      const field=id=>app.document.getElementById(id);
      check(app.StockRepair && !field('login-pin'),'Module de correction hors ligne, sans champ PIN dans le formulaire');
      await app.DB.dbPut('settings',{key:'pin_user_1',value:'0382'});
      field('login-username').value='demo';
      field('login-password').value='fictif';
      const login=app.handleLogin({preventDefault(){}});
      for(let i=0;i<140 && !field('pin-gate-overlay');i++) await sleep(50);
      check(app.document.querySelectorAll('#pin-gate-overlay .pin-dot').length===4,'Écran PIN à quatre points dans la version assemblée');
      for(const digit of '0382')app.document.querySelector('#pin-gate-overlay [data-n="'+digit+'"]').click();
      await login;
      check(!field('pin-gate-overlay') && app.DB.AppState.currentUser?.id===1,'PIN à zéro initial accepté');
      await sleep(1800);
      await app.renderStock(field('app-content'));
      const button=app.document.querySelector('[onclick="StockRepair.open(this)"]');
      check(button,'Bouton disponible dans Gestion des stocks');
      button.click();
      for(let i=0;i<100&&!field('repair-apply');i++)await sleep(30);
      check(field('repair-apply')?.disabled,'Bouton inactif si aucun écart');
      field('repair-close').click();
      await app.showLocalStockCheck(app.document.createElement('button'));
      check(field('global-modal')?.querySelector('[onclick="StockRepair.open(this)"]'),'Accès depuis le contrôle local');
      await fetch('/results',{method:'POST',body:JSON.stringify({passed,failures})});
      return;
    }
    check(await app.Auth.login('demo','fictif'),'Authentification locale sans accès réseau');
    const start=performance.now();
    for (let page=0;page<50;page++) {
      await new Promise((ok,fail)=>{
        const tx=database.transaction(['products','stock','lots','movements'],'readwrite');
        tx.oncomplete=ok;
        tx.onabort=()=>fail(tx.error);
        const products=tx.objectStore('products'), stock=tx.objectStore('stock');
        const lots=tx.objectStore('lots'), moves=tx.objectStore('movements');
        for(let k=1;k<=1000;k++) {
          const id=page*1000+k;
          products.add({id,code:'P'+id,name:'Test '+id,status:'active',_synced:true});
          stock.add({id,productId:id,quantity:10,_synced:true});
          lots.add({id,productId:id,quantity:10,status:'active',location:'rayon',_synced:true});
          for(let n=0;n<4;n++) moves.add({id:id*4+n,productId:id,quantity:[10,-5,10,-5][n],
            date:'2026-12-01T00:00:00.000Z',_synced:true});
        }
      });
    }
    const seeded=performance.now();
    await fetch('/phase/loaded',{method:'POST'});
    const backup=await app.DB.autoBackupToStorage();
    check(backup?.data.products.length===50000 && backup.data.movements.length===200000,'50 000 produits et 200 000 mouvements dans IndexedDB');
    const saved=await app.localSnapshot('latest/https://fictive.supabase.co');
    check(saved?.data.movements.length===200000 && saved.data.stock.length===50000 &&
      saved.data.lots.length===50000,'Relecture de la sauvegarde volumineuse');
    const lookup=app.StockLedger.stockIndex(saved.data.stock,saved.data.lots);
    check(saved.data.products.every(p=>lookup(p).currentStock===10 && !lookup(p).stockMismatch),'50 000 soldes et lots concordants');
    check(!app.StockLedger.unlinked(saved.data.products,saved.data.stock,saved.data.lots).length,
      'Aucune fausse référence sans fiche sur les 50 000 produits');
    await fetch('/phase/saved',{method:'POST'});
    const restoreStart=performance.now();
    const stores=['products','stock','lots','movements'];
    check(!!saved.checksum && saved.checksum===backup.checksum && location.hostname==='127.0.0.1' &&
      app.location.origin===location.origin && app.DB.AppState._confirmedOffline &&
      saved.data.settings.some(s=>s.key==='supabase_url' && s.value==='https://fictive.supabase.co'),
      'Empreinte et origine de la copie de test vérifiées avant restauration');
    await new Promise((resolve,reject)=>{
      const tx=database.transaction(stores,'readwrite');
      tx.oncomplete=resolve;
      tx.onabort=()=>reject(tx.error);
      for(const name of stores) tx.objectStore(name).clear();
    });
    const click=app.HTMLAnchorElement.prototype.click;
    app.HTMLAnchorElement.prototype.click=()=>{};
    try { await app.DB.restoreFromBackup(saved); }
    finally { app.HTMLAnchorElement.prototype.click=click; }
    const restored=await app.DB.readSnapshot(stores);
    for (const name of stores) {
      check(restored[name].length===saved.data[name].length && restored[name].every((row,i)=>{
        const expected=saved.data[name][i];
        return Object.keys(expected).every(k=>row[k]===expected[k]);
      }), 'Restauration et comparaison des '+restored[name].length+' lignes de '+name);
    }
    const latest=await app.localSnapshot('latest/https://fictive.supabase.co');
    check(latest.checksum===saved.checksum,'Sauvegarde automatique volumineuse conservée');
    await fetch('/phase/restored',{method:'POST'});
    const inspectStart=performance.now();
    const modal=app.UI.modal;
    let html='';
    try {
      app.UI.modal=(_,content)=>{html=content;};
      await app.showLocalStockCheck(app.document.createElement('button'));
    } finally { app.UI.modal=modal; }
    check(html.includes('50000 fiches') && html.includes('50000 soldes') && html.includes('200000 mouvements') &&
      html.includes('Aucun écart détecté dans cette copie locale'),
      'Contrôle de la caisse volumineuse sans faux écart');
    passed.push({chargement_ms:Math.round(seeded-start),sauvegarde_et_controles_ms:Math.round(restoreStart-seeded),
      restauration_et_controles_ms:Math.round(inspectStart-restoreStart),diagnostic_ms:Math.round(performance.now()-inspectStart)});
  } catch (error) { failures.push(String(error.stack||error)); }
  await fetch('/results',{method:'POST',body:JSON.stringify({passed,failures})});
};
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'ordivex-test-'));
let child, finished=false, cut=false;
const server = http.createServer((req,res)=>{
  const route = new URL(req.url,'http://localhost').pathname;
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self' 'unsafe-inline'; connect-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:");
  if (route==='/') {
    res.setHeader('Content-Type','text/html;charset=utf-8');
    return res.end('<body><script>('+probe.toString()+')('+process.argv.includes('--repair')+')</script>');
  }
  if (route==='/cut') { cut=true;return res.end(); }
  if (['/phase/loaded','/phase/saved','/phase/restored'].includes(route)) {
    console.log(route,Math.round(process.uptime()),'s');
    return res.end();
  }
  if (route.startsWith(scope)) {
    if (cut) return res.destroy();
    const name=route.slice(scope.length)||'index.html';
    if (name!=='sw.js' && !assets.has(name)) return res.writeHead(404).end();
    if (name==='icon.png') {
      res.setHeader('Content-Type','image/png');
      return res.end(fs.readFileSync(path.join(root,name)));
    }
    const type=name.endsWith('.js')?'application/javascript':name.endsWith('.css')?'text/css':name.endsWith('.html')?'text/html':'application/json';
    res.setHeader('Content-Type',type+';charset=utf-8');
    return res.end(source(name).replace(/const isLocalTestServer = [^;]*;/,'const isLocalTestServer = false;'));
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
const timeout = setTimeout(() => { console.error('Délai de test dépassé'); finish(1); }, 480000);
server.listen(0, '127.0.0.1', () => {
  child = spawn(browser, ['--headless=new', '--disable-background-networking', '--no-first-run',
    '--no-default-browser-check', '--disable-sync', '--disable-extensions', '--disable-gpu',
    '--user-data-dir=' + profile, 'http://127.0.0.1:' + server.address().port + '/'],
    { windowsHide: true, stdio: 'ignore' });
  child.on('exit', () => {
    if (!finished) finish(1);
    if (path.dirname(profile) === path.resolve(os.tmpdir()) && path.basename(profile).startsWith('ordivex-test-')) {
      fs.rm(profile, {recursive:true, force:true, maxRetries:5, retryDelay:300}, err => {
        if (err) console.warn('Profil de test conservé', profile);
      });
    }
  });
});
