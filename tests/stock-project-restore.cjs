// Cible Windows. Le transport MCP authentifié fournit call(). Aucune clé dans ce fichier.
// Vérification hors ligne : node tests/stock-project-restore.cjs <fichier.dpapi>
// Les rôles Supabase et deux identités factices sont simulés dans PostgreSQL jetable.
// Pas de restauration vers une URL ni de commande SQL reçue exécutée telle quelle.
'use strict';
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const {createHash,randomBytes,randomUUID} = require('node:crypto');
const {spawnSync} = require('node:child_process');
const {gzipSync,gunzipSync}=require('node:zlib');
const assert=require('node:assert/strict');
const project='ytyhqnmqrhvwdjscskbn';
const dir=()=>path.join(process.env.LOCALAPPDATA,'OrdiveX','Backups',project);
const sha=data=>createHash('sha256').update(data).digest('hex');
const read=name=>fs.readFileSync(path.resolve(__dirname,'..',name),'utf8');
const names = read('activation_acces_9_13_8.sql').split('allowed_names constant text[] := ARRAY[')[1]
  .split('];')[0].match(/[A-Za-z_]+/g).sort();
assert.equal(new Set(names).size,31);
const q=name=>{
  if(typeof name!=='string'||!name.length||/[\\\x00-\x1f]/.test(name)) throw Error('Identifiant incorrect');
  return '"'+name.replaceAll('"','""')+'"';
};
function protect(bytes, save) {
  const method=save?'Protect':'Unprotect';
  const ps="$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; " +
    "$b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); " +
    "$r=[Security.Cryptography.ProtectedData]::"+method+"($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); "+
    "[Console]::Write([Convert]::ToBase64String($r))";
  const r=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',ps], {
    windowsHide:true,input:bytes.toString('base64'),encoding:'utf8',maxBuffer:32*1024*1024,timeout:45000});
  if(r.status!==0||!r.stdout) throw Error('Protection Windows indisponible');
  return Buffer.from(r.stdout,'base64');
}
function unpack(file) {
  const record=JSON.parse(gunzipSync(protect(fs.readFileSync(file),false)));
  assert.equal(record.project,project);
  assert.equal(record.digest,sha(record.payload));
  const snap=JSON.parse(record.payload);
  assert.deepEqual(Object.keys(snap.data).sort(),names);
  assert.deepEqual(snap.relations.sort(),names);
  return snap;
}
const rowData = name => `SELECT '${name}' AS k,coalesce(jsonb_agg(to_jsonb(t)
  ORDER BY to_jsonb(t)::text COLLATE "C"),'[]'::jsonb)::text AS v FROM public.${q(name)} t`;
// Un seul SELECT par tranche. Vérifier le condensat de la totalité à chaque
// lecture, puis le recalculer sur le poste avant de créer le fichier chiffré.
const snapshotSql = `WITH business AS (${names.map(rowData).join(' UNION ALL ')}),
snapshot AS (SELECT convert_to(jsonb_build_object(
 'data',(SELECT jsonb_object_agg(k,v) FROM business),
 'relations',(SELECT jsonb_agg(relname ORDER BY relname) FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p','v','f','m')),
 'columns',(SELECT jsonb_agg(jsonb_build_array(table_name,column_name,data_type,is_nullable,column_default)
   ORDER BY table_name,ordinal_position) FROM information_schema.columns WHERE table_schema='public'),
 'constraints',(SELECT jsonb_agg(jsonb_build_array(c.relname,conname,pg_get_constraintdef(p.oid)) ORDER BY c.relname,conname)
   FROM pg_constraint p JOIN pg_class c ON p.conrelid=c.oid WHERE p.connamespace='public'::regnamespace),
 'indexes',(SELECT jsonb_agg(jsonb_build_array(tablename,indexname,indexdef) ORDER BY indexname)
   FROM pg_indexes i WHERE schemaname='public' AND NOT EXISTS
   (SELECT 1 FROM pg_constraint WHERE conindid=to_regclass(format('public.%I',i.indexname)))),
 'policies',(SELECT jsonb_agg(jsonb_build_array(tablename,policyname,permissive,roles,cmd,qual,with_check)
   ORDER BY tablename,policyname) FROM pg_policies WHERE schemaname='public'),
 'rls',(SELECT jsonb_agg(tablename ORDER BY tablename) FROM pg_tables WHERE schemaname='public' AND rowsecurity),
 'grants',(SELECT jsonb_agg(jsonb_build_array(table_name,grantee,privilege_type) ORDER BY table_name,grantee,privilege_type)
   FROM information_schema.table_privileges WHERE table_schema='public' AND grantee IN ('PUBLIC','anon','authenticated')),
 'sequences',jsonb_build_object('push_tracking_id_seq',(SELECT jsonb_build_array(last_value::text,is_called) FROM public.push_tracking_id_seq),
   'pull_tracking_id_seq',(SELECT jsonb_build_array(last_value::text,is_called) FROM public.pull_tracking_id_seq))
 )::text,'UTF8') AS b)
 SELECT octet_length(b) AS size,encode(sha256(b),'hex') AS digest,
        encode(substring(b from $start for $size),'base64') AS chunk FROM snapshot`;

async function capture(call) {
  const endpoint=await call('get_project_url');
  if(!endpoint.includes('https://'+project+'.supabase.co')) throw Error('Cible incorrecte');
  const chunks=[];
  let offset=0, digest, length, size=240000;
  while(!length || offset<length){
    const query=snapshotSql.replace('$start',String(offset+1)).replace('$size',String(size));
    const body=await call('execute_sql',{query});
    let page;
    try {
      const fragment=JSON.parse(body).result.match(/<untrusted-data-[a-z0-9-]+>\s*(\[[\s\S]*?\])\s*<\/untrusted-data-/i);
      [page]=JSON.parse(fragment[1]);
    } catch {
      if(size<=60000) throw Error('Page incomplète');
      size=60000;
      continue;
    }
    if(!offset){digest=page.digest;length=page.size;}
    assert.equal(digest,page.digest,'Base modifiée pendant la copie');
    assert.equal(length,page.size);
    const part=Buffer.from(page.chunk,'base64');
    assert.equal(part.length,Math.min(size,length-offset));
    chunks.push(part);
    offset+=part.length;
  }
  const payload=Buffer.concat(chunks).toString('utf8');
  assert.equal(sha(payload),digest,'Empreinte distante incorrecte');
  const created=new Date().toISOString();
  const archive=protect(gzipSync(JSON.stringify({project,digest,created,payload})),true);
  fs.mkdirSync(dir(),{recursive:true});
  const file=path.join(dir(),'public-'+created.replace(/[:.]/g,'-')+'.dpapi');
  fs.writeFileSync(file,archive,{flag:'wx',mode:0o600});
  const snap=unpack(file);
  console.log('Archive vérifiée',file,archive.length,'octets',Object.keys(snap.data).length,'tables',snap.policies.length,'politiques');
  console.log('SHA256 du fichier',sha(archive));
  return file;
}
module.exports={capture,unpack};

function recreate(snap) {
  const check=(yes,label)=>assert(yes,label);
  const types=new Set(['bigint','boolean','integer','jsonb','numeric','text','timestamp with time zone']);
  const clauses=new Set([null,'true',"(auth.role() = 'authenticated'::text)"]);
  const privileges=new Set(['INSERT','SELECT','UPDATE','DELETE','REFERENCES','TRIGGER','TRUNCATE']);
  const table=n=>{check(names.includes(n),'table');return 'public.'+q(n);};
  const statements=['BEGIN;', 'SET LOCAL search_path=public;', "SET LOCAL timezone='UTC';",
    'CREATE ROLE authenticated; CREATE ROLE anon; CREATE SCHEMA auth;',
    'CREATE TABLE auth.users (id uuid PRIMARY KEY);',
    "CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;",
    'CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$SELECT current_user::text$$;',
    'GRANT USAGE ON SCHEMA auth TO anon,authenticated;'];
  for(const [seq,[last,called]] of Object.entries(snap.sequences)) {
    check(/^(?:push|pull)_tracking_id_seq$/.test(seq)&&/^\d+$/.test(last)&&typeof called==='boolean','séquence');
    statements.push(`CREATE SEQUENCE public.${q(seq)}; SELECT setval('public.${seq}',${last},${called});`);
  }
  for(const name of names) {
    const cols=snap.columns.filter(c=>c[0]===name).map(([,col,type,nullable,def])=>{
      check(types.has(type),'type');
      check(def===null || /^(?:\d+|true|false|now\(\)|'[A-Za-zÀ-ÿ\[\]]*'::(?:text|jsonb)|nextval\('(?:pull|push)_tracking_id_seq'::regclass\))$/.test(def),'valeur par défaut');
      return q(col)+' '+type+(nullable==='NO'?' NOT NULL':'')+(def?' DEFAULT '+def:'');
    });
    statements.push('CREATE TABLE '+table(name)+' ('+cols.join(',')+');');
    const raw=Buffer.from(snap.data[name]).toString('base64');
    statements.push(`INSERT INTO ${table(name)} SELECT * FROM jsonb_populate_recordset(NULL::${table(name)},convert_from(decode('${raw}','base64'),'UTF8')::jsonb);`);
  }
  for(const [t,con,def] of snap.constraints.sort((a,b)=>Number(a[2].startsWith('FOREIGN'))-Number(b[2].startsWith('FOREIGN')))) {
    check(/^(PRIMARY KEY|UNIQUE) \((id|key|username)\)$/.test(def) ||
      def==='FOREIGN KEY (insuranceid) REFERENCES insurances(id) ON DELETE SET NULL','contrainte');
    statements.push('ALTER TABLE '+table(t)+' ADD CONSTRAINT '+q(con)+' '+def+';');
  }
  for(const [t,index,def] of snap.indexes) {
    const column=def.match(/ USING btree \("?([a-zA-Z_]+)"?\)$/)?.[1];
    check(!!column && /^CREATE (?:UNIQUE )?INDEX /.test(def),'index');
    const prefix=def.startsWith('CREATE UNIQUE ')?'CREATE UNIQUE INDEX ':'CREATE INDEX ';
    statements.push(prefix+q(index)+' ON '+table(t)+' ('+q(column)+');');
  }
  for(const t of snap.rls) statements.push('ALTER TABLE '+table(t)+' ENABLE ROW LEVEL SECURITY;');
  for(const [t,role,permission] of snap.grants) {
    check(['anon','authenticated','PUBLIC'].includes(role)&&privileges.has(permission),'privilèges');
    statements.push('GRANT '+permission+' ON '+table(t)+' TO '+role+';');
  }
  for(const [t,policy,kind,roles,cmd,using,withCheck] of snap.policies) {
    check(kind==='PERMISSIVE'&&roles.length===1&&roles[0]==='public','rôle');
    check(['ALL','SELECT','UPDATE','INSERT','DELETE'].includes(cmd)&&clauses.has(using)&&clauses.has(withCheck),'politique');
    statements.push('CREATE POLICY '+q(policy)+' ON '+table(t)+' FOR '+cmd+' TO PUBLIC'+
      (using?' USING ('+using+')':'')+(withCheck?' WITH CHECK ('+withCheck+')':'')+';');
  }
  statements.push('COMMIT;');
  return statements.join('\n');
}

async function rehearse(file) {
  const snap=unpack(file);
  const schema=recreate(snap);
  const bin = process.env.PG_BIN || (process.platform === 'win32' ? 'C:/Program Files/PostgreSQL/18/bin' : '');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ordivex-rehearsal-'));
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
      if (cmd==='psql') {const err=String(result.stderr||'').match(/ERROR:\s+([^\r\n]{1,90})/); throw new Error(cmd+' '+(err?err[1].split('DETAIL')[0]:'erreur'));}
      const log = path.join(base,'server.log');
      const message = result.error || result.stderr || result.stdout ||
        (fs.existsSync(log) && fs.readFileSync(log,'utf8').slice(-500)) || result.signal;
      throw new Error(cmd + ' ' + message);
    }
    return result.stdout?.trim() || '';
  }
  const args = ['-X','-qAt','-v','ON_ERROR_STOP=1'];
  const sql = (query, database = 'postgres') => pg('psql', [...args,'-d',database], query);
  let started = false;
  let phase='démarrage';
  const verify=(db='postgres',migrated=false)=>{
    const rows=sql("SET timezone='UTC';\n"+names.map(n=>{
      const fields=snap.columns.filter(c=>c[0]===n).map(c=>q(c[1])).join(',');
      const select=migrated?rowData(n).replace('FROM public.'+q(n)+' t','FROM (SELECT '+fields+' FROM public.'+q(n)+') t'):rowData(n);
      return 'SELECT k,counted,encode(sha256(convert_to(v,\'UTF8\')),\'hex\') FROM ('+select+') x CROSS JOIN (SELECT count(*) counted FROM public.'+q(n)+') c;';
    }).join('\n'),db).split(/\r?\n/);
    assert.equal(rows.length,names.length);
    let total=0;
    for(const line of rows) {
      const [name,count,hash]=line.split('|');
      assert.equal(hash,sha(snap.data[name]),'Différence sur '+name);
      total+=Number(count);
    }
    console.log('Comparaison SHA-256',phase,rows.length,'tables',total,'lignes identiques');
  };
  try {
    const port=await localPort();
    env.PGPORT = port;
    const file = path.join(base, 'pw');
    fs.writeFileSync(file, password, {mode:0o600});
    pg('initdb', ['-D',data,'-U',env.PGUSER,'-E','UTF8','--no-sync','--locale=C','--auth=scram-sha-256','--pwfile='+file]);
    fs.unlinkSync(file);
    pg('pg_ctl', ['-D',data,'-l',path.join(base,'server.log'),'-o','-h 127.0.0.1 -p '+port,'-w','start']);
    started = true;
    phase='chargement';
    sql(schema);
    verify();
    const fingerprintSql=read('tests/supabase-stock-fingerprints.sql');
    const baseline=JSON.parse(sql(fingerprintSql));
    assert.equal(baseline.lecture_complete,true);
    assert.equal(Object.keys(baseline.tables).length,11);
    for (const [name,result] of Object.entries(baseline.tables)) {
      assert.equal(result.lignes,JSON.parse(snap.data[name]).length);
      assert.match(result.sha256,/^[0-9a-f]{64}$/);
    }
    phase='pg_dump et pg_restore';
    const dump=path.join(base,'test.dump');
    pg('pg_dump',['-Fc','-f',dump]);
    sql('CREATE DATABASE restored');
    pg('pg_restore',['--exit-on-error','-d','restored',dump]);
    verify('restored');
    assert.deepEqual(JSON.parse(sql(fingerprintSql,'restored')),baseline);
    // Sur la copie locale seulement. Une variation sans différence de nombre de lignes
    // doit être détectée avant d'annuler la transaction et de revérifier le témoin.
    const altered=fingerprintSql.replace('REPEATABLE READ READ ONLY;',
      'REPEATABLE READ; UPDATE public.stock SET quantity=quantity+1 WHERE id=(SELECT min(id) FROM public.stock WHERE quantity>0);')
      .replace('COMMIT;', 'ROLLBACK;');
    assert(!altered.includes('COMMIT;') && altered.includes('UPDATE public.stock'));
    const changed=JSON.parse(sql(altered,'restored'));
    assert.equal(changed.tables.stock.lignes,baseline.tables.stock.lignes);
    assert.notEqual(changed.tables.stock.sha256,baseline.tables.stock.sha256);
    assert.notEqual(changed.sha256,baseline.sha256);
    assert.deepEqual(JSON.parse(sql(fingerprintSql,'restored')),baseline);
    console.log('Empreinte des 11 tables de stock et pièces',baseline.sha256);
    const preflight=()=>JSON.parse(sql(read('tests/supabase-pilot-preflight.sql'),'restored'));
    const before=preflight();
    assert.equal(before.tables_absentes.length,0);
    assert.equal(before.fonction_stock_presente,false);
    phase='simulation des accès';
    const run=query=>sql(query,'restored');
    const admin=randomUUID(), other=randomUUID();
    run("INSERT INTO auth.users VALUES ('"+admin+"'),('"+other+"');");
    const update=read(require('./prepare-supabase.cjs').existing);
    run(update);
    verify('restored');
    require('./pilot-identify.cjs').testPairing(run,admin,other);
    run("INSERT INTO ordivex_private.terminals(user_id,label) VALUES ('"+admin+"','QA-9.13.8');");
    run(require('./supabase-installation.cjs').activate(update));
    const as=id=>"SET ROLE authenticated; SET request.jwt.claim.sub='"+id+"'; ";
    const access=names.map(n=>"SELECT '"+n+"',count(*) FROM public."+q(n)+";").join('\n');
    const counts=s=>Object.fromEntries(run(s+access).split(/\r?\n/).map(l=>l.split('|')));
    const authorized=counts(as(admin)), denied=counts(as(other)), reference=counts('');
    assert.deepEqual(authorized,reference,'Lecture refusée au poste autorisé');
    assert(Object.values(denied).every(v=>v==='0'));
    assert.throws(()=>run('SET ROLE anon; SELECT count(*) FROM public.stock;'));
    phase='contrôle du stock après la mise à jour';
    run(read('tests/supabase-stock-check.sql'));
    verify('restored',true);
    assert.equal(run('SELECT count(*) FROM ordivex_private.stock_operations;'),'0');
    const after=preflight();
    assert.deepEqual(after,{tables_absentes:[],colonnes_absentes:[],tables_ou_vues_anonymes:0,
      tables_truncate:0,tables_sans_filtre_poste:0,registre_present:true,
      fonction_stock_presente:true,fonction_stock_invoquable:true});
    console.log('Contrôle des droits et des colonnes après migration OK');
    console.log('Trois migrations, accès comparés, ventes et reprises, annulation de la transaction OK');
  } catch(error) {
    console.error('Phase interrompue',phase);
    throw error;
  } finally {
    if(started&&fs.existsSync(path.join(data,'postmaster.pid'))) pg('pg_ctl',['-D',data,'-m','fast','-w','stop']);
    if(path.dirname(base)===path.resolve(os.tmpdir()) && path.basename(base).startsWith('ordivex-rehearsal-')) {
      fs.rmSync(base,{recursive:true,force:true,maxRetries:8,retryDelay:400});
    }
  }
}
if(require.main===module) rehearse(process.argv[2]).catch(e=>{
  console.error('Erreur',String(e.message).split('\n')[0].slice(0,115));
  process.exitCode=1;
});

