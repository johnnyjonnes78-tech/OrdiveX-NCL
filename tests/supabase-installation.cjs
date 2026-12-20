// Appelé dans l'instance PostgreSQL jetable de stock-concurrency.cjs uniquement.
'use strict';
const assert=require('node:assert/strict');
const bundles=require('./prepare-supabase.cjs');

function activate(script) {
  const mode="SET LOCAL ordivex.mode_9138 = 'preparation';";
  assert.equal(script.split(mode).length,2);
  return script.replace(mode,"SET LOCAL ordivex.mode_9138 = 'activation';");
}

function check(sql,read,uid,other) {
  bundles.verify();
  const install=read(bundles.fresh),update=read(bundles.existing);
  const use=id=>"SET ROLE authenticated; SET request.jwt.claim.sub='"+id+"'; ";
  const status="SELECT public.ordivex_terminal_status()->>'allowed',public.ordivex_terminal_status()->>'enforced'";
  const enroll="INSERT INTO ordivex_private.terminals(user_id,label) VALUES ('"+uid+"','QA-9.13.8');";
  const count='SELECT count(*),sum(quantity) FROM public.stock';
  sql('CREATE ROLE service_role');
  const modules=['invoices','shifts','insurances','"insurancePayments"'];
  const inventory=['inventories','"inventoryAdjustments"'];
  for (const database of ['limitedpharmacy','newpharmacy','oldpharmacy']) {
    sql('CREATE DATABASE '+database);
    const run=query=>sql(query,database);
    const diagnostic=()=>run(read('supabase_diagnostic_synchronisation_9_13_8.sql'));
    run(`CREATE SCHEMA auth;
      CREATE TABLE auth.users(id uuid PRIMARY KEY);
      INSERT INTO auth.users VALUES ('${uid}'),('${other}');
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
        SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$SELECT current_user::text$$;
      GRANT USAGE ON SCHEMA auth TO anon,authenticated;
      CREATE PUBLICATION supabase_realtime;`);
    assert.throws(()=>run(update),/incomplet/);
    if(database==='newpharmacy') {
      run(install);
      assert.equal(run(use(uid)+status),'false|true');
      assert.equal(run('SELECT count(*) FROM ordivex_private.terminals'),'0');
      assert.throws(()=>run(use(uid)+enroll));
      run(enroll);
      run('INSERT INTO stock(id,"productId",quantity) VALUES (101,42,27)');
    } else {
      // Reproduire une installation antérieure avant d'ajouter le bloc 9.13.8.
      run(read('supabase_schema.sql'));
      run(read('supabase_nouvelle_pharmacie_complements.sql'));
      // Sans droits par défaut, le schéma historique omet quatre tables.
      if (database!=='limitedpharmacy') {
        run('GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO anon,authenticated;');
      }
      run('INSERT INTO stock(id,"productId",quantity) VALUES (101,42,27)');
      const rights="SELECT count(*) FROM pg_policies WHERE schemaname='public'";
      const before=run(rights);
      run(update); run(update);
      assert.equal(run(use(uid)+status),'false|false');
      if (database==='limitedpharmacy') {
        const restricted='{insurancePayments,insurances,invoices,shifts}';
        assert.equal(diagnostic(),'0|f|f|f|{inventories,inventoryAdjustments}|'+restricted+'|'+restricted);
      }
      assert.equal(run(rights),before);
      assert.equal(run('SET ROLE anon; '+count),'1|27');
      function originalRights(){
        if(database!=='limitedpharmacy') return;
        for (const table of modules) {
          assert.equal(run("SELECT has_table_privilege('authenticated','public."+table+"','SELECT')"),'f');
          assert.throws(()=>run(use(uid)+'SELECT * FROM public.'+table+' LIMIT 0;'));
        }
        for(const table of inventory) assert.equal(run("SELECT to_regclass('public."+table+"') IS NULL"),'t');
      }
      originalRights();
      assert.throws(()=>run(activate(update)),/Aucun poste/);
      run(enroll);
      run('INSERT INTO stock(id,"productId",quantity) VALUES (102,42,9)');
      assert.throws(()=>run(activate(update)),/ordivex_stock_product/);
      assert.equal(run(use(uid)+status),'true|false');
      assert.match(diagnostic(),/^1\|f\|f\|f\|/);
      assert.equal(run('SET ROLE anon; '+count),'2|36');
      assert.equal(run(rights),before);
      originalRights();
      assert.equal(run("SELECT to_regprocedure('public.ordivex_stock_apply(jsonb)') IS NULL"),'t');
      run('DELETE FROM stock WHERE id=102');
      run(activate(update)); run(activate(update));
    }
    run(update);
    assert.throws(()=>run(install),/Installation refus/);
    assert.equal(run(use(uid)+status),'true|true');
    assert.equal(diagnostic(),'1|t|t|t|{}|{}|{}');
    assert.equal(run(use(other)+status),'false|true');
    assert.equal(run(use(other)+count),'0|');
    assert.throws(()=>run('SET ROLE anon; '+count));
    assert.equal(run(use(uid)+count),'1|27');
    for(const table of [...modules,...inventory]) {
      run(use(uid)+'SELECT * FROM public.'+table+' LIMIT 0;');
      assert.throws(()=>run('SET ROLE anon; SELECT * FROM public.'+table+' LIMIT 0;'));
      if (database==='limitedpharmacy') {
        assert.equal(run("SELECT has_table_privilege('authenticated','public."+table+"','DELETE,TRUNCATE')"),'f');
      }
    }
    // Les lignes témoins sont visibles uniquement sur un poste inscrit.
    const sample="INSERT INTO public.invoices(id) VALUES(42); INSERT INTO public.shifts(id) VALUES('t'); "+
      "INSERT INTO public.insurances(id,name) VALUES(42,'test'); INSERT INTO public.\"insurancePayments\"(id) VALUES(42);";
    const updateSamples=modules.map(table=>'UPDATE public.'+table+' SET id=id;').join(' ');
    const counts=modules.map(table=>'SELECT count(*) FROM public.'+table+';').join(' ');
    const testAs=id=>run('BEGIN; '+use(uid)+sample+updateSamples+'RESET ROLE; '+use(id)+counts+' ROLLBACK;').replaceAll('\r','');
    assert.equal(testAs(uid),'1\n1\n1\n1');
    assert.equal(testAs(other),'0\n0\n0\n0');
    assert.deepEqual(JSON.parse(run(read('tests/supabase-pilot-preflight.sql'))),{
      tables_absentes:[],colonnes_absentes:[],tables_ou_vues_anonymes:0,tables_truncate:0,
      tables_sans_filtre_poste:0,registre_present:true,fonction_stock_presente:true,fonction_stock_invoquable:true
    });
    run(read('tests/supabase-stock-check.sql'));
    assert.equal(run(count),'1|27');
    assert.equal(run('SELECT count(*) FROM ordivex_private.stock_operations'),'0');
    if (database==='newpharmacy' && process.argv.includes('--inventory-backup')) {
      require('./stock-inventory-replay.cjs')(run,read,uid,process.argv[process.argv.indexOf('--inventory-backup')+1]);
    }
    if (database==='limitedpharmacy') require('./employee-access.cjs')(run,read,uid,other,activate(update));
    console.log('Installation, autorisations, ventes, inventaire et conservation du stock OK',database);
  }
}
module.exports={check,activate};
