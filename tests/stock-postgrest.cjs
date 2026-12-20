// Essai réservé à la pharmacie de test via un client MCP propriétaire.
// Les secrets et jetons restent dans le processus Node. Le pont Chrome ne reçoit
// que les soldes synthétiques, les statuts de test et les reçus fictifs.
const assert = require('node:assert/strict');
const {randomBytes} = require('node:crypto');
const {isolatedSchema} = require('./supabase-stock-isolated.cjs');
const registers = require('./stock-registers.cjs');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const delay = ms => new Promise(resolve => setTimeout(resolve,ms));

function fixture(ids) {
  assert.ok(ids.length===2 && ids.every(id=>uuid.test(id)) && ids[0]!==ids[1]);
  const {prefix:p, vault:v, setup, isolate, tables} = isolatedSchema();
  assert.match(p,/^ordivex_qa_[0-9a-f]{16}$/);
  const trusted = ids.map(id=>"'"+id+"'::uuid").join(',');
  const snapshot = tables.map(t=>`'${t.replaceAll('"','')}',(SELECT coalesce(jsonb_agg(t ORDER BY id),'[]') FROM ${p}.${t} t)`).join(',\n');
  const endpoints = [
    ['status','','',p+'.ordivex_terminal_status()'],
    ['apply','p_op jsonb','jsonb',p+'.ordivex_stock_apply(p_op)'],
    ['snapshot','','',`jsonb_build_object(${snapshot}, 'receipts',(SELECT count(*) FROM ${v}.stock_operations))`]
  ];
  // Aucun droit supplémentaire sur les tables publiques métier. Trois noms aléatoires
  // accessibles uniquement aux deux identités de cet essai pour 10 minutes au plus.
  const functions = endpoints.map(([name,args,types,expression])=>`
    CREATE FUNCTION public.${p}_${name}(${args}) RETURNS jsonb
    LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
    AS $qa$
    BEGIN
      IF auth.uid() IS NULL OR auth.uid() NOT IN (${trusted})
         OR NOT EXISTS (SELECT 1 FROM ${v}.lifetime WHERE clock_timestamp() < registered_at + interval '10 minutes')
        THEN RAISE EXCEPTION 'QA access denied' USING ERRCODE='42501'; END IF;
      RETURN ${expression};
    END; $qa$;
    REVOKE ALL ON FUNCTION public.${p}_${name}(${types}) FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.${p}_${name}(${types}) TO authenticated;`).join('\n');
  const create = `DO $provision$ BEGIN
    PERFORM set_config('lock_timeout','2s',true);
    CREATE SCHEMA ${p};
    CREATE SCHEMA ${v};
    REVOKE ALL ON SCHEMA ${p} FROM PUBLIC,anon,authenticated;
    GRANT USAGE ON SCHEMA ${p} TO authenticated;
    CREATE TABLE ${v}.fake_users (id uuid PRIMARY KEY);
    INSERT INTO ${v}.fake_users VALUES ('${ids[0]}'),('${ids[1]}');
    ${setup}
    ${isolate('migration_acces_9_13_8.sql')}
    INSERT INTO ${v}.terminals(user_id,label) VALUES ('${ids[0]}','QA-9.13.8'), ('${ids[1]}','QA-B');
    ${isolate('activation_acces_9_13_8.sql')}
    ${isolate('migration_stock_9_13_8.sql')}
    CREATE TABLE ${v}.lifetime(registered_at timestamptz NOT NULL DEFAULT clock_timestamp());
    REVOKE ALL ON TABLE ${v}.lifetime FROM PUBLIC,anon,authenticated;
    GRANT SELECT ON ${v}.lifetime TO authenticated;
    ALTER TABLE ${v}.lifetime ENABLE ROW LEVEL SECURITY;
    CREATE POLICY qa_read ON ${v}.lifetime FOR SELECT TO authenticated USING ((SELECT auth.uid()) IN (${trusted}));
    INSERT INTO ${v}.lifetime DEFAULT VALUES;
    INSERT INTO ${p}.products(id,code,name,status,"salePrice","updatedAt")
      SELECT i,'QA-'||i,'Test '||i,'active',10,100 FROM generate_series(101,103) i;
    INSERT INTO ${p}.stock(id,"productId",quantity,"updatedAt") VALUES (201,101,10,100),(202,102,10,100),(203,103,20,100);
    INSERT INTO ${p}.lots(id,"productId",quantity,status,location,"updatedAt") VALUES
      (301,101,10,'active','rayon',100),(302,102,10,'active','rayon',100);
    ${functions}
    NOTIFY pgrst,'reload schema';
  END; $provision$;
  SELECT true AS prepared;`;
  const cleanup = `DO $cleanup$ BEGIN
    PERFORM set_config('lock_timeout','3s',true);
    ${endpoints.map(([name,,types])=>'DROP FUNCTION IF EXISTS public.'+p+'_'+name+'('+types+');').join('\n')}
    DROP FUNCTION IF EXISTS ${p}.ordivex_stock_apply(jsonb);
    DROP FUNCTION IF EXISTS ${p}.ordivex_terminal_status();
    DROP TABLE IF EXISTS ${tables.map(t=>p+'.'+t).join(',')},${v}.stock_operations;
    DROP FUNCTION IF EXISTS ${v}.terminal_allowed();
    DROP TABLE IF EXISTS ${v}.terminals,${v}.lifetime,${v}.fake_users;
    DROP SCHEMA IF EXISTS ${p},${v};
    NOTIFY pgrst,'reload schema';
  END; $cleanup$;
  SELECT to_regnamespace('${p}') IS NULL AND to_regnamespace('${v}') IS NULL
    AND NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace='public'::regnamespace AND starts_with(proname,'${p}_')) AS cleaned;`;
  const setB = enabled => `UPDATE ${v}.terminals SET enabled=${enabled?'true':'false'} WHERE user_id='${ids[1]}' RETURNING enabled;`;
  return {prefix:p,create,cleanup,setB};
}

async function run({origin, key, sql}) {
  assert.match(origin,/^https:\/\/[a-z0-9]{20}\.supabase\.co$/);
  if (!/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) throw Error('Clé publique manquante');
  const marker = 'ordivex-qa-' + randomBytes(18).toString('hex');
  const sessions = new Map();
  const http = async (route, role, body) => {
    const headers = {apikey:key,'Content-Type':'application/json'};
    if (role) headers.Authorization = 'Bearer ' + sessions.get(role).token;
    const res = await fetch(origin+route,{method:'POST',headers,redirect:'error',
      body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
    const data = await res.json().catch(()=>null);
    return {http:res.status,data};
  };
  const state = `SELECT (SELECT count(*) FROM public.products) AS products,
    (SELECT count(*) FROM public.sales) AS sales, (SELECT count(*) FROM public.movements) AS movements,
    (SELECT sum(quantity) FROM public.stock) AS units,
    (SELECT count(*) FROM public.stock s LEFT JOIN public.products p ON p.id=s."productId" WHERE p.id IS NULL) AS unlinked,
    (SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND starts_with(proname,'ordivex_qa_')) AS qa_rpc,
    (SELECT count(*) FROM pg_namespace WHERE starts_with(nspname,'ordivex_qa_')) AS qa_schemas;`;
  const before = (await sql(state))[0];
  assert.equal(before.qa_rpc,0);
  assert.equal(before.qa_schemas,0);
  let test;
  try {
    for (const role of ['A','B']) {
      const {http:code,data} = await http('/auth/v1/signup',null,{data:{ordivex_test:marker}});
      if (code!==200 || !data?.user?.is_anonymous || !uuid.test(data.user.id) || !data.access_token) {
        throw Error('Ouverture du poste de test impossible, HTTP '+code);
      }
      sessions.set(role,{uid:data.user.id,token:data.access_token});
      assert.equal(data.user.user_metadata?.ordivex_test===marker,true);
    }
    test = fixture([...sessions.values()].map(s=>s.uid));
    console.log('Espace jetable',test.prefix);
    assert.equal((await sql(test.create))[0].prepared,true);
    async function request(action,role,body={},expect=200) {
      const route = '/rest/v1/rpc/'+test.prefix+'_'+action;
      for (let i=0;i<15;i++) {
        const response = await http(route,role,body);
        if (response.http===404 && response.data?.code==='PGRST202') {await delay(750);continue;}
        if (response.http!==expect) {
          const code=String(response.data?.code || '');
          throw Error('RPC '+action+' HTTP '+response.http+' '+(/^[0-9A-Z]+$/.test(code)?code:''));
        }
        return response.data;
      }
      throw Error('Actualisation du schéma PostgREST non confirmée');
    }
    const status = role=>request('status',role);
    const snapshot = role=>request('snapshot',role);
    for (const [role,s] of sessions) {
      const check=await status(role);
      assert.ok(check.uid===s.uid && check.allowed && check.enforced);
    }
    await request('apply',null,{p_op:{}},401);
    await sql(test.setB(false));
    assert.equal((await status('B')).allowed,false);
    assert.equal((await snapshot('B')).products.length,0);
    const refused = await request('apply','B',{p_op:{}},403);
    assert.equal(refused.code,'42501');
    await sql(test.setB(true));
    assert.ok((await status('B')).allowed);
    console.log('API sans session et poste révoqué refusés, poste B rétabli');
    const applied = new Map();
    let retried = 0;
    const rpc = async (op,role)=>{
      const receipt=await request('apply',role,{p_op:op});
      if (applied.has(op.id)) {
        assert.deepEqual(receipt,applied.get(op.id));
        retried++;
      } else applied.set(op.id,receipt);
      return receipt;
    };
    const answers=await registers({snapshot,status,rpc});
    assert.ok(retried>=1);
    assert.equal(applied.size,4);
    const [a,b] = await Promise.all([snapshot('A'),snapshot('B')]);
    assert.deepEqual(a,b);
    assert.deepEqual(a.stock.map(r=>r.quantity),[3,17,20]);
    assert.equal(a.sales.length,2);
    assert.equal(a.saleItems.length,2);
    assert.equal(a.movements.length,4);
    assert.equal(a.receipts,4);
    for (const r of a.stock.slice(0,2)) {
      assert.equal(a.lots.filter(l=>l.productId===r.productId).reduce((n,l)=>n+l.quantity,0),r.quantity);
      assert.equal(a.movements.filter(m=>m.productId===r.productId).reduce((n,m)=>n+m.quantity,10),r.quantity);
    }
    console.log('API PostgREST',JSON.stringify({answers,retried,operations:applied.size,stock:a.stock.map(r=>r.quantity),
      tickets:a.sales.length,movements:a.movements.length,receipts:a.receipts}));
  } finally {
    try {
      if (test) assert.equal((await sql(test.cleanup))[0].cleaned,true);
    } finally {
      for (const [role] of sessions) {
        const signedOut = await http('/auth/v1/logout?scope=local',role,{}).catch(()=>null);
        if (signedOut?.http!==204) console.warn('Déconnexion à contrôler',role,signedOut?.http);
      }
      if (sessions.size) {
        const ids = [...sessions.values()].map(s=>"'"+s.uid+"'::uuid").join(',');
        // Seulement les UUID renvoyés par les inscriptions de cette exécution.
        // Le marqueur aléatoire est un contrôle de nettoyage supplémentaire.
        const [left] = await sql(`DELETE FROM auth.users u WHERE id IN (${ids}) AND is_anonymous
            AND raw_user_meta_data->>'ordivex_test' = '${marker}' AND created_at > now()-interval '15 minutes'
            AND NOT EXISTS (SELECT 1 FROM auth.sessions s WHERE s.user_id=u.id);
          SELECT (SELECT count(*) FROM auth.sessions WHERE user_id IN (${ids})) AS sessions,
                 (SELECT count(*) FROM auth.users WHERE id IN (${ids})) AS accounts;`);
        assert.deepEqual(left,{sessions:0,accounts:0});
      }
      assert.deepEqual((await sql(state))[0],before);
    }
  }
}
module.exports = {fixture,run};
