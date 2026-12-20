// node tests/stock-concurrency.cjs. PostgreSQL isolé et deux profils Chrome jetables.
// Aucun accès à une pharmacie ni aux variables de connexion d'une base existante.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { randomBytes } = require('node:crypto');
const {spawnSync, execFile} = require('node:child_process');
const assert = require('node:assert/strict');
const registers = require('./stock-registers.cjs');
const run = require('node:util').promisify(execFile);
const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const bin = process.env.PG_BIN || (process.platform === 'win32' ? 'C:/Program Files/PostgreSQL/18/bin' : '');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ordivex-pg-'));
const data = path.join(base, 'db');
const password = randomBytes(32).toString('hex');
// Le système choisit un port local disponible, hors des plages réservées.
async function localPort() {
  const server = require('node:net').createServer();
  return new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(0,'127.0.0.1',()=>{
      const port = String(server.address().port);
      server.close(error=>error ? reject(error) : resolve(port));
    });
  });
}
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('PG')));
Object.assign(env, { PGHOST:'127.0.0.1', PGUSER:'test_user', PGPASSWORD:password,
  PGDATABASE:'postgres', PGCLIENTENCODING:'UTF8' });
const opt = { env, windowsHide:true, encoding:'utf8', maxBuffer: 16 * 1024 * 1024 };
function pg(cmd, args, input) {
  const stdio = cmd === 'pg_ctl' && args.includes('start') ? 'ignore' : 'pipe';
  const result = spawnSync(path.join(bin, cmd), args, { ...opt, stdio, input, timeout:120000 });
  if (result.status !== 0) {
    const log = path.join(base,'server.log');
    const message = result.error || result.stderr || result.stdout ||
      (fs.existsSync(log) && fs.readFileSync(log,'utf8').slice(-500)) || result.signal;
    throw new Error(cmd + ' ' + message);
  }
  return result.stdout?.trim() || '';
}
const args = ['-X','-qAt','-v','ON_ERROR_STOP=1'];
// Si psql refuse le projet dès le début d'un gros fichier, Windows peut
// fermer l'entrée standard avant la fin de l'envoi et masquer l'erreur SQL.
let batchId=0;
function sql(query, database = 'postgres') {
  const options=[...args,'-d',database];
  if (query.length<16000) return pg('psql',options,query);
  const file=path.join(base,'batch-'+(++batchId)+'.sql');
  fs.writeFileSync(file,query,{flag:'wx',mode:0o600});
  return pg('psql',[...options,'-f',file]);
}
let started = false;
const terminals = ['00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002'];
const other = '00000000-0000-4000-8000-000000000003';
const asUser = uid => "SET ROLE authenticated; SET request.jwt.claim.sub = '" + uid + "'; ";
function testAccess(migration) {
  // Reproduire les droits larges et les politiques permissives de l'ancien schéma.
  sql(`CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    INSERT INTO auth.users VALUES ('${terminals[0]}'), ('${terminals[1]}'), ('${other}');
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    GRANT USAGE ON SCHEMA auth TO authenticated, anon;
    GRANT ALL ON ALL TABLES IN SCHEMA public TO authenticated, anon;
    DO $$ DECLARE t record;
    BEGIN
      FOR t IN SELECT tablename FROM pg_tables WHERE schemaname='public' LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t.tablename);
        EXECUTE format('CREATE POLICY old_open ON public.%I FOR ALL TO PUBLIC USING (true) WITH CHECK (true)',t.tablename);
      END LOOP;
    END $$;`);
  const bootstrap = read('migration_acces_9_13_8.sql');
  const restrict = read('activation_acces_9_13_8.sql');
  assert.equal(sql('SET ROLE anon; SELECT count(*) FROM stock;'),'3');
  sql(bootstrap);
  sql(bootstrap);
  assert.throws(()=>sql(restrict),/Aucun poste/);
  assert.throws(()=>sql(migration),/Activer les acc/);
  assert.equal(sql(asUser(other)+"SELECT public.ordivex_terminal_status()->>'enforced'"),'false');
  assert.throws(()=>sql(asUser(other)+`INSERT INTO ordivex_private.terminals(user_id,label) VALUES ('${other}','x')`));
  sql(`INSERT INTO ordivex_private.terminals(user_id,label)
       VALUES ('${terminals[0]}','QA-9.13.8'), ('${terminals[1]}','Caisse B')`);
  sql('CREATE TABLE other_public(id int); GRANT SELECT ON other_public TO anon;');
  assert.throws(()=>sql(restrict),/hors p/);
  sql('DROP TABLE other_public');
  sql(restrict);
  sql(restrict);
  assert.throws(()=>sql('SET ROLE anon; SELECT * FROM stock'));
  assert.throws(()=>sql('SET ROLE anon; SELECT public.ordivex_terminal_status()'));
  assert.throws(()=>sql(asUser(other)+'INSERT INTO stock(id,"productId",quantity) VALUES (999,999,100)'));
  assert.equal(sql(asUser(other)+"SELECT count(*),public.ordivex_terminal_status()->>'allowed' FROM stock"),'0|false');
  for (const uid of terminals) {
    const status = JSON.parse(sql(asUser(uid)+'SELECT public.ordivex_terminal_status()'));
    assert.deepEqual(status,{uid,allowed:true,enforced:true});
    assert.equal(sql(asUser(uid)+'SELECT count(user_id) FROM ordivex_private.terminals'),'1');
    assert.equal(sql(asUser(uid)+'SELECT count(*) FROM stock'),'3');
  }
  assert.throws(()=>sql(asUser(terminals[0])+'TRUNCATE stock'));
  sql(`UPDATE ordivex_private.terminals SET enabled=false WHERE user_id='${terminals[1]}'`);
  assert.equal(sql(asUser(terminals[1])+'SELECT count(*) FROM stock'),'0');
  sql(`UPDATE ordivex_private.terminals SET enabled=true WHERE user_id='${terminals[1]}'`);
  console.log('Postes A et B contrôlés, accès public, auto-inscription et poste révoqué refusés');
}
function init(port) {
  env.PGPORT = port;
  const file = path.join(base, 'pw');
  fs.writeFileSync(file, password, {mode:0o600});
  pg('initdb', ['-D',data,'-U',env.PGUSER,'-E','UTF8','--no-sync','--locale=C','--auth=scram-sha-256','--pwfile='+file]);
  fs.unlinkSync(file);
  pg('pg_ctl', ['-D',data,'-l',path.join(base,'server.log'),'-o','-h 127.0.0.1 -p '+port,'-w','start']);
  started = true;
  const schema = read('supabase_schema.sql')+'\n'+read('supabase_nouvelle_pharmacie_complements.sql');
  const tables = [...schema.matchAll(/^CREATE TABLE [^;]+;/gm)].map(m=>m[0]);
  assert.ok(tables.length >= 18);
  sql('CREATE ROLE anon; CREATE ROLE authenticated; ' + tables.join('\n') +
    ' GRANT SELECT,INSERT,UPDATE ON ALL TABLES IN SCHEMA public TO authenticated;');
  require('./supabase-installation.cjs').check(sql,read,terminals[0],other);
  if (process.argv.includes('--installation')) return;
  sql('INSERT INTO products(id,code,name,status,"salePrice","updatedAt") SELECT i, \'T\'||i,\'demo\'||i,\'active\',10,100 FROM generate_series(101,103) i;' +
    'INSERT INTO stock(id,"productId",quantity,"updatedAt") VALUES (201,101,10,100),(202,102,10,100),(203,103,20,100);' +
    'INSERT INTO lots(id,"productId",quantity,status,location,"updatedAt") VALUES (301,101,10,\'active\',\'rayon\',100),(302,102,10,\'active\',\'rayon\',100);');
  const links=read('tests/supabase-stock-links.sql');
  assert.match(sql(links),/SOLDE_POSITIF\|2\|2\|20\|2\|20\|0/);
  const check=sql('BEGIN; DELETE FROM products WHERE id=101; '+
    links.replace('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;','').replace('COMMIT;','ROLLBACK;'));
  assert.match(check,/ID_SANS_FICHE\|1\|1\|10\|1\|10\|0/);
  const migration = read('migration_stock_9_13_8.sql');
  testAccess(migration);
  sql(migration);
  sql(migration);
  const approved = asUser(terminals[0]);
  assert.throws(()=>sql(asUser(other)+"SELECT public.ordivex_stock_apply('{}'::jsonb)"),/Poste non autoris/);
  assert.throws(()=>sql(approved+'DELETE FROM products WHERE id=101'));
  assert.equal(sql(approved+'UPDATE stock SET quantity=0 WHERE id=201; SELECT quantity FROM stock WHERE id=201'),'10');
  assert.throws(()=>sql(approved+'INSERT INTO stock(id,"productId",quantity) VALUES (999,999,0)'));
  assert.throws(()=>sql(`BEGIN; DELETE FROM products WHERE id=101; ${approved}
    SELECT public.ordivex_stock_apply('{"id":"00000000000000000000000000000011","changes":[
      {"table":"products","row":{"id":101,"updatedAt":45,"name":"Autre produit"},"base":null}]}');`),/Stock sans fiche/);
  assert.equal(sql('SELECT count(*) FROM products'),'3');
  sql(read('tests/supabase-stock-check.sql'));
  // Le même générateur doit fonctionner sur un schéma anonymisé et sur Supabase.
  const isolated = sql('BEGIN;\n' + require('./supabase-stock-isolated.cjs')() + '\nROLLBACK;').split('|');
  assert.equal(isolated[1],'t');
  const verification = JSON.parse(isolated[0]);
  assert.ok(verification.directUpdateBlocked && verification.unregisteredBlocked);
  assert.equal(verification.stock,3);
  const api = require('./stock-postgrest.cjs').fixture(terminals);
  assert.equal(sql(api.create),'t');
  try {
    assert.equal(sql(approved+"SELECT public."+api.prefix+"_status()->>'allowed'"),'true');
    assert.equal(sql(approved+"SELECT jsonb_array_length(public."+api.prefix+"_snapshot()->'products')"),'3');
    assert.throws(()=>sql(asUser(other)+"SELECT public."+api.prefix+"_snapshot()"),/access denied/);
    assert.equal(sql(api.setB(false)),'f');
    assert.throws(()=>sql(asUser(terminals[1])+"SELECT public."+api.prefix+"_apply('{}')"),/Poste non autoris/);
    assert.equal(sql(api.setB(true)),'t');
  } finally { assert.equal(sql(api.cleanup),'t'); }
  assert.equal(sql('SELECT count(*) FROM ordivex_private.stock_operations'),'0');
  assert.equal(sql("SELECT has_function_privilege('anon','public.ordivex_stock_apply(jsonb)','EXECUTE')"),'f');
  console.log('Double migration et droits OK');
}
function snapshot() {
  const result = {};
  for (const name of ['products','stock','lots','movements','sales','"saleItems"']) {
    result[name.replaceAll('"','')] = JSON.parse(sql('SELECT coalesce(json_agg(t),\'[]\') FROM '+name+' t'));
  }
  return result;
}
async function rpc(op, role) {
  // Base64 comme donnée SQL, jamais de requête fournie par le navigateur.
  const raw = Buffer.from(JSON.stringify(op)).toString('base64');
  const uid = role ? terminals[role === 'A' ? 0 : 1]
    : op.changes.some(c => c.table === 'sales' && c.row.id % 2 === 0) ? terminals[1] : terminals[0];
  const query = asUser(uid) + "SELECT public.ordivex_stock_apply(convert_from(decode('"+raw+"','base64'),'UTF8')::jsonb)";
  const {stdout} = await run(path.join(bin,'psql'), [...args,'-c',query], opt);
  return JSON.parse(stdout);
}
async function verify(answers) {
  const snap = snapshot();
  assert.deepEqual(snap.stock.sort((a,b)=>a.id-b.id).map(r=>r.quantity),[3,17,20]);
  assert.equal(snap.sales.length,2);
  assert.equal(snap.saleItems.length,2);
  assert.equal(snap.movements.length,4);
  assert.equal(snap.lots.reduce((n,l)=>n+l.quantity,0),20);
  assert.equal(sql('SELECT count(*) FROM ordivex_private.stock_operations'),'4');
  console.log('Caisses',JSON.stringify(answers),'stock=3,17,20 tickets=2 mouvements=4 opérations=4');
  const startedAt = Date.now();
  sql("INSERT INTO products(id,code,name,status) SELECT i,'P'||i,'Test'||i,'active' FROM generate_series(10001,60000)i;"+
    'INSERT INTO stock(id,"productId",quantity,"updatedAt") SELECT i,i,10,1 FROM generate_series(10001,60000)i;'+
    "INSERT INTO lots(id,\"productId\",quantity,status) SELECT i,i,10,'active' FROM generate_series(10001,60000)i;"+
    "INSERT INTO movements(id,\"productId\",quantity,type) SELECT i,10001+((i-1)%50000),CASE WHEN i<=100000 THEN 5 ELSE -5 END,'TEST' FROM generate_series(1,200000)i;");
  const sale = (i, qty=1) => {
    const pid=10001, movement=500001+i, sale=600001+i;
    const line=(table,row,base=null)=>({table,row:{updatedAt:1000+i,...row},base});
    return {id:randomBytes(16).toString('hex'),absolute:[],changes:[
      line('sales',{id:sale,status:'completed',total:qty}),
      line('lots',{id:pid,productId:pid,status:'active',quantity:10-qty,location:'rayon'},
        {quantity:10,status:'active',location:'rayon'}),
      line('stock',{id:pid,productId:pid,quantity:10-qty,lastMovementId:movement},{quantity:10}),
      line('movements',{id:movement,productId:pid,quantity:-qty,stockBefore:10,stockAfter:10-qty,type:'EXIT'}),
      line('saleItems',{id:700001+i,productId:pid,saleId:sale,quantity:qty,lotId:pid})
    ]};
  };
  const batch=Array.from({length:8},(_,i)=>sale(i));
  const start=Date.now();
  const results=await Promise.all([...batch,...batch].map(rpc));
  assert.deepEqual(results.slice(0,8),results.slice(8));
  await assert.rejects(rpc({...sale(9),id:batch[0].id}),/Identifiant/);
  await assert.rejects(rpc(sale(10,3)),/insuffisant/);
  await assert.rejects(rpc({...sale(11),absolute:[10001]}),/Inventaire/);
  const invalid=sale(12);
  invalid.changes.at(-1).row.id=700001;
  await assert.rejects(rpc(invalid),/duplicate key/);
  assert.equal(sql('SELECT quantity FROM stock WHERE id=10001'),'2');
  assert.equal(sql('SELECT quantity FROM lots WHERE id=10001'),'2');
  assert.equal(sql('SELECT count(*) FROM sales'),'10');
  assert.equal(sql('SELECT count(*) FROM ordivex_private.stock_operations'),'12');
  console.log('8 ventes en parallèle, chacune envoyée deux fois. 4 refus attendus, aucune écriture partielle.',Date.now()-start,'ms');
  const monitor = sql(read('tests/supabase-stock-monitor.sql')).split('|');
  // Le produit 103 est le témoin historique sans lot.
  assert.deepEqual(monitor.slice(1,9),['0','0','0','1','0','0','0','12']);
  assert.deepEqual(monitor.slice(-4),['0','0','0','0']);
  const orphans=sql('BEGIN; DELETE FROM products WHERE id=10001; '+
    read('tests/supabase-stock-monitor.sql').replace('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;','')
      .replace('COMMIT;','ROLLBACK;')).split('|');
  assert.deepEqual(orphans.slice(-4),['1','2','1','12']);
  const file = path.join(base,'backup.dump');
  pg('pg_dump',['-Fc','-f',file]);
  pg('createdb',['restored']);
  pg('pg_restore',['--exit-on-error','-d','restored',file]);
  const counts={};
  for (const table of ['products','stock','lots','movements','sales','"saleItems"','ordivex_private.stock_operations']) {
    const digest='SELECT count(*) || chr(47) || md5(string_agg(md5(to_jsonb(t)::text),\'\' ORDER BY id)) FROM '+table+' t';
    const source=sql(digest);
    assert.equal(sql(digest,'restored'),source,table);
    counts[table]=source.split('/')[0];
  }
  assert.equal(sql(asUser(other)+'SELECT count(*) FROM stock','restored'),'0');
  assert.equal(sql(asUser(terminals[0])+'SELECT count(*) FROM stock','restored'),counts.stock);
  assert.equal(sql(asUser(other)+'SELECT count(*) FROM ordivex_private.stock_operations','restored'),'0');
  assert.equal(sql(asUser(terminals[1])+'SELECT count(*) FROM ordivex_private.stock_operations','restored'),'12');
  console.log('Charge, export et restauration contrôlés',JSON.stringify(counts),Date.now()-startedAt,'ms');
}
(async()=>{
  try {
    init(await localPort());
    if (process.argv.includes('--installation')) return;
    const answers = await registers({snapshot, rpc, status:role=>{
      const uid = terminals[role === 'A' ? 0 : 1];
      return JSON.parse(sql(asUser(uid)+'SELECT public.ordivex_terminal_status()'));
    }});
    await verify(answers);
  }
  finally {
    if (started && fs.existsSync(path.join(data,'postmaster.pid'))) pg('pg_ctl',['-D',data,'-m','fast','-w','stop']);
    if (path.dirname(base)===path.resolve(os.tmpdir()) && /^ordivex-pg-[a-zA-Z0-9]+$/.test(path.basename(base))) {
      fs.rmSync(base,{recursive:true,force:true,maxRetries:8,retryDelay:400});
    }
  }
})().catch(e=>{console.error(e.message);process.exitCode=1;});
