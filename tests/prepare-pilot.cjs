// node tests/prepare-pilot.cjs
// Copie uniquement les ressources statiques de l'application. Aucun accès réseau.
'use strict';
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const {createHash}=require('node:crypto');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const source=p=>fs.readFileSync(path.join(root,p));
const version=JSON.parse(source('version.json')).version;
assert.match(version,/^\d+\.\d+\.\d+$/);
const hash=b=>createHash('sha256').update(b).digest('hex');
const html=source('index.html').toString();
const worker=source('sw.js').toString();
assert(worker.includes("CACHE_PREFIX + '"+version+"'"));
const precache=worker.match(/const ASSETS = \[([\s\S]*?)\];/)[1];
const assets=new Set([...precache.matchAll(/'\.\/([^']+)'/g)].map(m=>m[1]));
const files=[...assets,'sw.js','version.json'].sort();
const entry=['index.html','sw.js','icon.png','manifest.json','version.json'];
for(const file of entry) assert(files.includes(file),file);
for(const link of html.matchAll(/<(?:script|link|img)\b[^>]*?\s(?:src|href)="([^"]+)"/gi)) {
  if (/^https?:|^data:|^\$\{/.test(link[1])) continue;
  const [name,params]=link[1].replace(/^\.\//,'').split('?');
  assert(assets.has(name),'Ressource non préchargée '+name);
  if(/\.(js|css)$/.test(name)) assert.equal(params,'v='+version,'Version incohérente '+name);
}
const content=new Map();
for(const name of files) {
  assert(entry.includes(name)||/^(js\/(?:[A-Za-z0-9_-]+\/)*[\w.-]+\.js|css\/[\w.-]+\.css)$/.test(name),name);
  assert(!name.includes('..'));
  const file=path.resolve(root,name);
  assert.equal(fs.realpathSync(file),file);
  const buf=source(name);
  if(name!=='icon.png'){
    assert(!/sb_(?:secret|publishable)_[a-zA-Z0-9_-]{16,}|eyJhbGci[\w-]+\.[\w-]+\.[\w-]+|-----BEGIN [A-Z ]*PRIVATE KEY-----|https:\/\/[a-z]{20}\.supabase\.co/.test(buf.toString()),'Configuration sensible dans '+name);
  }
  content.set(name,buf);
}
const output=path.join(process.env.LOCALAPPDATA||os.homedir(),'OrdiveX','Pilotes');
fs.mkdirSync(output,{recursive:true});
const folder=fs.mkdtempSync(path.join(output,version+'-'));
const staging=path.join(folder,'source');
const site=path.join(folder,'site');
const zip=path.join(folder,'OrdiveX-'+version+'-pilote.zip');
for(const [name,buf] of content){
  const dest=path.join(staging,name);
  fs.mkdirSync(path.dirname(dest),{recursive:true});
  fs.writeFileSync(dest,buf,{flag:'wx'});
}
fs.mkdirSync(site);
const tar=(...args)=>execFileSync(process.platform==='win32'?'tar.exe':'bsdtar',args,{windowsHide:true,encoding:'utf8'});
tar('-a','-cf',zip,'-C',staging,...files);
assert.deepEqual(tar('-tf',zip).trim().split(/\r?\n/).sort(),files);
tar('-xf',zip,'-C',site);
const lines=files.map(name=>{
  const checksum=hash(content.get(name));
  assert.equal(hash(fs.readFileSync(path.join(site,name))),checksum);
  return checksum+'  '+name;
});
const digest=hash(fs.readFileSync(zip));
fs.writeFileSync(path.join(folder,'SHA256SUMS.txt'),[digest+'  '+path.basename(zip),...lines.map(l=>l.replace('  ','  site/'))].join('\n')+'\n',{flag:'wx'});
console.log(JSON.stringify({version,site,zip,files:files.length,sha256:digest}));
