// node --use-system-ca tests/stock-supabase-read.cjs
// Utilise NEXT_PUBLIC_SUPABASE_URL et NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY en mémoire.
// Deux origines de stockage indépendantes, aucun identifiant de pharmacie enregistré.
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
const {randomBytes} = require('node:crypto');
const endpoint = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL);
const apiKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
if (!/^https:\/\/[a-z0-9]+\.supabase\.co\/$/.test(endpoint.href) || !apiKey?.startsWith('sb_publishable_')) {
  throw Error('Projet de test et clé publiable requis.');
}
const allowed = {
  products:'id,code,status,updatedAt',
  stock:'id,productId,quantity,updatedAt',
  lots:'id,productId,quantity,status,location,expiryDate,updatedAt',
  movements:'id,productId,quantity,type,date,updatedAt'
};
const token = randomBytes(24).toString('hex');
const children=[], results=[], counts={};
const scripts = ['vendor/supabase.min','db','stock-ledger','stock-sync'].map(name=>'/js/'+name+'.js');
let requests=0,done=false,cut=false;
async function client(role,tables) {
  const report={role};
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  try {
    window.NM={isOnline:()=>true,notifyMutation(){},requestSync(){}};
    await DB.initDB();
    const sb=supabase.createClient(location.origin,'lecture-seule',{
      auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},
      global:{headers:{'x-test-role':role,'x-test-session':location.pathname.split('/')[1]}}
    });
    // Cette sonde teste exclusivement la pagination GET publique avant migration.
    // Aucune session créée. L'autorisation réelle se teste sur le schéma isolé.
    sb.rpc = name => {
      if (name !== 'ordivex_terminal_status') throw Error('RPC hors périmètre de lecture');
      return {abortSignal:async()=>({data:{uid:'test-lecture',allowed:false,enforced:false}})};
    };
    getSupabaseClient=async()=>sb;
    const pull=async manual=>DB._internalPullFromSupabase(manual);
    const stamp=()=>localStorage.getItem('pharma_last_pull_ts');
    if(role==='B'){
      let interrupted=false;
      try { await pull(true); } catch (e) { interrupted=e.message==='network_offline'; }
      report.partialMovements=(await DB.dbGetAll('movements')).length;
      check(interrupted && !stamp(),'Coupure non détectée ou horodatage avancé');
    }
    await pull(false);
    check(stamp(),'Téléchargement incomplet après reprise');
    const hash=async rows=>{
      const bytes=new TextEncoder().encode(JSON.stringify(rows));
      const value=await crypto.subtle.digest('SHA-256',bytes);
      return Array.from(new Uint8Array(value), b=>b.toString(16).padStart(2,'0')).join('');
    };
    const inspect=async()=>{
      const data=await DB.readSnapshot(Object.keys(tables));
      const sums={}, fingerprints={};
      let conflicts=0;
      for(const [name,cols] of Object.entries(tables)){
        const keys=cols.split(',');
        sums[name]=data[name].length;
        fingerprints[name]=await hash(data[name].map(row=>keys.map(k=>row[k])));
        conflicts+=data[name].filter(r=>r._stockConflict || r._synced!==true).length;
      }
      const lookup=StockLedger.stockIndex(data.stock,data.lots);
      const stat={nonInitialises:0,zero:0,ecarts:0,conflits:conflicts,ruptureAvecLots:0};
      for(const product of data.products){
        const s=lookup(product);
        if(s.uninitialized)stat.nonInitialises++;
        if(s.currentStock===0)stat.zero++;
        if(s.stockMismatch)stat.ecarts++;
        if(s.currentStock===0 && s.lotSum>0)stat.ruptureAvecLots++;
      }
      const productIds=new Set(data.products.map(r=>r.id));
      const unlinked=data.stock.filter(r=>!productIds.has(r.productId));
      const unlinkedLots=data.lots.filter(r=>!productIds.has(r.productId));
      const units=rows=>rows.reduce((total,r)=>total+r.quantity,0);
      stat.stocksSansProduit=unlinked.length;
      stat.unitesSansProduit=units(unlinked);
      stat.unitesTotales=units(data.stock);
      stat.lotsSansProduit=unlinkedLots.length;
      stat.unitesLotsSansProduit=units(unlinkedLots.filter(StockLedger.physical));
      stat.mouvementsSansProduit=data.movements.filter(r=>!productIds.has(r.productId)).length;
      return {sums,stat,fingerprints};
    };
    Object.assign(report,await inspect());
    await pull(false);
    check(stamp(),'Lecture incrémentale incomplète');
    const next=await inspect();
    check(JSON.stringify(report.fingerprints)===JSON.stringify(next.fingerprints),'Données modifiées à la resynchronisation');
    check(!(await StockSync.pendingOperations()).length,'Une écriture a été générée');
    report.incremental=true;
  } catch (e) { report.error=String(e.message).slice(0,180); }
  await fetch('/result',{method:'POST',headers:{'x-test-session':location.pathname.split('/')[1]},body:JSON.stringify(report)});
}

const server=http.createServer(async (req,res)=>{
  try {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self' 'unsafe-inline'; connect-src 'self'");
    const origin='http://127.0.0.1:'+server.address().port;
    const route=new URL(req.url,origin);
    if (req.headers.host!==new URL(origin).host) return res.writeHead(403).end();
    if (scripts.includes(route.pathname)){
      res.setHeader('Content-Type','application/javascript;charset=utf-8');
      return res.end(fs.readFileSync(path.join(root,route.pathname.slice(1))));
    }
    for (const role of ['A','B']) {
      if(route.pathname==='/'+token+'/'+role) {
        res.setHeader('Content-Type','text/html;charset=utf-8');
        return res.end('<meta charset=utf-8><body>'+scripts.map(s=>'<script src="'+s+'"></script>').join('')+
          '<script>('+client.toString()+')("'+role+'",'+JSON.stringify(allowed)+')</script>');
      }
    }
    if(req.headers['x-test-session']!==token) return res.writeHead(403).end();
    if(route.pathname==='/result' && req.method==='POST'){
      let raw='';
      for await(const chunk of req) raw+=chunk;
      results.push(JSON.parse(raw));
      res.end();
      if(results.length===2) finish();
      return;
    }
    // La passerelle transmet exclusivement des lectures sur quatre projections.
    if(!['GET','HEAD'].includes(req.method) || !/^\/rest\/v1\/\w+$/.test(route.pathname)) return res.writeHead(405).end();
    const table=route.pathname.split('/').at(-1);
    res.setHeader('Content-Type','application/json');
    if(!Object.hasOwn(allowed,table)){
      res.setHeader('Content-Range','*/0');
      return res.end('[]');
    }
    const role=req.headers['x-test-role'];
    const offset=Number(route.searchParams.get('offset')||0);
    const url=new URL(route.pathname,endpoint);
    url.searchParams.set('select',allowed[table]);
    for(const key of ['order','offset','limit','updatedAt']){
      if(route.searchParams.has(key)) url.searchParams.set(key,route.searchParams.get(key));
    }
    const reply=await fetch(url,{method:req.method,redirect:'error',headers:{apikey:apiKey,Prefer:'count=exact'},signal:AbortSignal.timeout(12000)});
    requests++;
    const range=reply.headers.get('content-range');
    if(!reply.ok || !range) throw Error('Réponse Supabase '+table+' HTTP '+reply.status);
    if(req.method==='HEAD') counts[table]=Number(range.split('/')[1]);
    const body=await reply.text();
    // Couper après réception de la première page et avant remise de la seconde au navigateur.
    if(role==='B' && table==='movements' && !cut && offset>=1000){
      cut=true;
      res.writeHead(200,{'Content-Length':100});
      res.write('[');
      return setTimeout(()=>res.destroy(),35);
    }
    res.setHeader('Content-Range',range);
    res.writeHead(reply.status);
    res.end(body);
  } catch(e) {
    console.error('Échec de la passerelle',e.cause?.code||e.name);
    res.writeHead(503).end('{"message":"network_offline"}');
  }
});

function finish(){
  if(done)return;
  done=true;
  clearTimeout(timer);
  const same=results.length===2 && results.every(r=>!r.error && r.incremental &&
    Object.keys(allowed).every(t=>r.sums[t]===counts[t] && r.fingerprints[t]===results[0].fingerprints[t]));
  console.log(JSON.stringify({lectures:requests,coupure:cut,comptages:counts,memesDonnees:same,
    caisses:results.map(({fingerprints,...result})=>result)},null,2));
  const mismatch=results.some(({stat:s})=>s && (s.conflits || s.ecarts || s.ruptureAvecLots ||
    s.stocksSansProduit || s.lotsSansProduit || s.mouvementsSansProduit));
  // 1 = interruption ou comparaison impossible. 2 = données incohérentes sur les deux postes.
  process.exitCode=(!same || !cut) ? 1 : mismatch ? 2 : 0;
  server.close();
  server.closeAllConnections();
  for(const child of children)child.kill();
}
const timer=setTimeout(finish,125000);
server.listen(0,'127.0.0.1',()=>{
  for(const role of ['A','B']){
    const profile=fs.mkdtempSync(path.join(os.tmpdir(),'ordivex-sb-'));
    const env={...process.env};
    delete env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    delete env.NEXT_PUBLIC_SUPABASE_URL;
    const child=spawn(browser,['--headless=new','--no-first-run','--disable-background-networking','--no-default-browser-check',
      '--disable-sync','--disable-extensions','--disable-gpu','--user-data-dir='+profile,
      'http://127.0.0.1:'+server.address().port+'/'+token+'/'+role],{windowsHide:true,stdio:'ignore',env});
    children.push(child);
    child.on('exit',()=>{
      if(!done)finish();
      if(path.dirname(profile)===path.resolve(os.tmpdir()) && /^ordivex-sb-[a-zA-Z0-9]+$/.test(path.basename(profile))){
        fs.rm(profile,{recursive:true,force:true,maxRetries:8,retryDelay:500},err=>{if(err)console.warn('Profil temporaire à vérifier');});
      }
    });
  }
});
