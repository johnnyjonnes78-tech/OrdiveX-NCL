// Seuls les comptes de la base temporaire de stock-concurrency.cjs sont utilisés.
'use strict';
const assert=require('node:assert/strict');
module.exports=(run,read,manual,employee,activate)=>{
  const script=read('migration_connexion_employes_9_13_9.sql');
  const as=id=>"SET ROLE authenticated; SET request.jwt.claim.sub='"+id+"'; ";
  const call=(user='agent',password='test-only',pin=null)=>"SELECT public.ordivex_employee_login('"+user+"','"+password+"',"+(pin?"'"+pin+"'":"NULL")+");";
  const login=(...args)=>JSON.parse(run(as(employee)+call(...args)));
  const count="SELECT count(*) FROM public.stock;";
  const allowed=()=>run(as(employee)+count);
  const status=()=>JSON.parse(run(as(employee)+'SELECT public.ordivex_terminal_status()'));
  const logout=id=>run(as(employee)+"SELECT public.ordivex_employee_logout('"+id+"');");
  assert.equal(status().employeeLogin,true);
  run(script);
  run(`INSERT INTO public.app_users (id,name,username,password,role,active)
      VALUES(10,'Agent','Agent','test-only','caissier',true),(11,'Off','inactive','blocked','caissier',false),
        (12,'Direction','direction','fixture-admin','admin',true);
    INSERT INTO public.settings(key,value) VALUES ('pin_user_10','6382'),('pin_user_12','3471'),('user_permissions_10','{"settings_users":false}');`);
  assert.throws(()=>run('SET ROLE anon; '+call()));
  assert.throws(()=>run(as(employee)+'SELECT * FROM ordivex_private.employee_sessions;'));
  assert.equal(login('inactive','blocked').status,'denied');
  assert.equal(login('agent','bad').status,'denied');
  assert.equal(login().status,'pin_required');
  assert.equal(login('agent','test-only','9999').status,'denied');
  assert.equal(allowed(),'0');
  const ok=login(' AGENT ','test-only','6382');
  assert.equal(ok.status,'ok');
  assert.equal(ok.account.password,undefined);
  assert.deepEqual(JSON.parse(ok.permissions),{settings_users:false});
  assert(!JSON.stringify(ok).includes('6382'));
  assert.equal(status().employeeId,10);
  assert.equal(allowed(),'1');
  assert.equal(run(as(employee)+'SELECT count(*) FROM app_users;'),'1');
  assert.equal(run(as(employee)+"SELECT count(*) FROM settings WHERE key='pin_user_12';"),'0');
  assert.throws(()=>run(as(employee)+"INSERT INTO app_users(id,username,active,role) VALUES(19,'added',true,'admin')"));
  run(as(employee)+"UPDATE app_users SET role='admin' WHERE id=10");
  assert.equal(run("SELECT role FROM app_users WHERE id=10"),'caissier');
  const second=login('agent','test-only','6382');
  assert.equal(logout(ok.loginId),'f');
  assert.equal(allowed(),'1');
  assert.equal(logout(second.loginId),'t');
  assert.equal(allowed(),'0');
  assert.equal(login('agent','test-only','6382').status,'ok');
  run("UPDATE app_users SET active=false WHERE id=10");
  assert.equal(allowed(),'0');
  run("UPDATE app_users SET active=true WHERE id=10");
  assert.equal(allowed(),'0');
  assert.equal(login('agent','test-only','6382').status,'ok');
  run("UPDATE app_users SET password='changed' WHERE id=10");
  assert.equal(allowed(),'0');
  run("INSERT INTO ordivex_private.terminals(user_id,label,enabled) VALUES('"+employee+"','disabled',false)");
  assert.equal(login('agent','changed','6382').status,'denied');
  run("DELETE FROM ordivex_private.terminals WHERE user_id='"+employee+"';");
  assert.equal(run(as(manual)+count),'1');
  run("DELETE FROM ordivex_private.terminals WHERE user_id='"+manual+"';");
  run(activate);
  assert.equal(login('agent','changed','6382').status,'ok');
  assert.equal(allowed(),'1');
  const sale=read('tests/supabase-stock-check.sql').replace(
    /DO \$test_identity\$[\s\S]*?\$test_identity\$;/,
    "SET LOCAL request.jwt.claim.sub='"+employee+"';"
  );
  assert(!sale.includes('$test_identity$') && sale.includes('SET LOCAL ROLE authenticated;'));
  run(sale);
  assert.equal(allowed(),'1');
  run("UPDATE ordivex_private.employee_sessions SET expires_at=now()-interval '1 hour'");
  assert.equal(allowed(),'0');
  for(let i=0;i<12;i++) assert.equal(login('agent','incorrect').status,'denied');
  assert.equal(login('agent','changed','6382').status,'limited');
  assert.equal(run('SELECT count(*) FROM ordivex_private.terminals'),'0');
  console.log('Compte employé, PIN, refus, déconnexion, expiration et révocation OK');
};
