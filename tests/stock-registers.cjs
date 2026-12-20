// Deux caisses Chrome isolées. Seules les opérations sur des données fictives
// sont envoyées à l'adaptateur fourni. Les accès Supabase restent hors du navigateur.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { randomBytes } = require('node:crypto');
const {spawn} = require('node:child_process');
const http = require('node:http'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const browser = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/chromium', '/usr/bin/google-chrome'].find(p => p && fs.existsSync(p));
if (!browser) throw Error('CHROME_PATH requis');

module.exports = async function registers({snapshot, status, rpc}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ordivex-registers-'));
  const token = randomBytes(24).toString('hex');
  const active = new Map(), answers = [];
  let dropped = false, barrier, server, timer, closed = false;
  const profiles = { A:path.join(base,'A'), B:path.join(base,'B') };
  function browserStart(role, restart=false) {
    if (closed) return;
    const child = spawn(browser, ['--headless=new','--disable-background-networking','--no-first-run',
      '--no-default-browser-check','--disable-sync','--disable-extensions','--disable-gpu',
      '--user-data-dir='+profiles[role], 'http://127.0.0.1:'+server.address().port+'/'+role+(restart?'?restart':'')+'#'+token],
      {windowsHide:true,stdio:'ignore'});
    active.set(role,child);
  }
  const scripts = ['/js/vendor/supabase.min.js','/js/db.js','/js/stock-ledger.js','/js/stock-sync.js','/js/auth.js',
    '/js/mobile-money.js','/js/pages/pos.js','/tests/stock-restart.js'];
  const html = '<meta charset="utf-8"><body><div id="app-content"></div><script>'+
    'window.NM={notifyMutation(){},requestSync(){},isOnline(){return navigator.onLine}};'+
    'window.UI={toast(){},daysUntilExpiry(){return 1000}};</script>'+
    scripts.map(p=>'<script src="'+p+'"></script>').join('');
  try {
    await new Promise((resolve,reject) => {
      server = http.createServer(async (req,res) => {
        try {
          const send = payload => {res.setHeader('Content-Type','application/json');res.end(JSON.stringify(payload));};
          res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self' 'unsafe-inline'; connect-src 'self'");
          if (/^\/[AB](\?restart)?$/.test(req.url)) {
            res.setHeader('Content-Type','text/html');return res.end(html);
          }
          if (scripts.includes(req.url)) {
            res.setHeader('Content-Type','application/javascript;charset=utf-8');
            return res.end(read(req.url.slice(1)));
          }
          if (req.url.startsWith('/rest/v1/app_users?') && req.method === 'GET') {
            const filter = new URL(req.url,'http://localhost').searchParams.get('username');
            assert.equal(filter,'ilike.autre');
            return send([{id:3,username:'autre',password:'test3',role:'admin',active:true,updatedAt:100}]);
          }
          if (req.headers['x-qa-token'] !== token) return res.writeHead(403).end();
          if (req.method !== 'POST' || req.headers.origin !== 'http://127.0.0.1:'+server.address().port) return res.writeHead(404).end();
          let body='';
          for await (const chunk of req) body+=chunk;
          const {role,p_op:op,result} = JSON.parse(body);
          const poste = role || req.headers['x-qa-poste'];
          if (!['A','B'].includes(poste)) return res.writeHead(400).end();
          if (req.url==='/rest/v1/rpc/ordivex_terminal_status') return send(await status(poste));
          if (req.url==='/snapshot') return send(await snapshot(poste));
          if (req.url==='/rest/v1/rpc/ordivex_stock_apply') {
            const receipt = await rpc(op, poste);
            if (!dropped && op.changes.some(c=>c.table==='stock' && c.row.productId===102)) {
              dropped = true;
              res.writeHead(200,{'Content-Type':'application/json', 'Content-Length':500});
              res.write('{"data":');
              return setTimeout(()=>res.destroy(),50);
            }
            return send(receipt);
          }
          if (req.url==='/barrier') {
            if (!barrier) { barrier = send; return; }
            barrier({}); barrier = null; return send({});
          }
          if (req.url==='/kill') {
            const child = active.get(role);
            child.once('exit',()=>setTimeout(()=>browserStart(role,true),650));
            child.kill('SIGKILL'); return;
          }
          if (req.url==='/result') {
            send({});
            if (result.error) return reject(Error(result.error));
            answers.push(result);
            if (answers.length===2) resolve();
            return;
          }
          res.writeHead(404).end();
        } catch (error) { res.destroy(); reject(error); }
      });
      timer=setTimeout(()=>reject(Error('Délai des caisses dépassé '+JSON.stringify(answers))),150000);
      server.listen(0,'127.0.0.1',()=>{browserStart('A');browserStart('B');});
    });
    assert.ok(dropped, 'Réponse tronquée non reproduite');
    assert.equal(answers.find(a=>a.role==='A')?.receipts,17);
    assert.equal(answers.find(a=>a.role==='B')?.stock,3);
    return answers;
  } finally {
    closed = true;
    clearTimeout(timer);
    if (server) { server.close(); server.closeAllConnections(); }
    await Promise.all([...active.values()].map(child => new Promise(resolve => {
      if (child.exitCode !== null || child.signalCode !== null) return resolve();
      child.once('exit',resolve);
      child.kill();
    })));
    if (path.dirname(base)===path.resolve(os.tmpdir()) && /^ordivex-registers-[a-zA-Z0-9]+$/.test(path.basename(base))) {
      fs.rmSync(base,{recursive:true,force:true,maxRetries:8,retryDelay:400});
    }
  }
};
