// Uniquement sur le cluster de test jetable lancé par stock-concurrency.cjs.
'use strict';
const assert=require('node:assert/strict');
module.exports=(run,read,uid,other)=>{
  const source=read('supabase_controle_stock_9_13_12.sql');
  const grant=source.replace("ordivex.maintenance_uid=''","ordivex.maintenance_uid='"+uid+"'");
  const api=(request,actor=uid)=>JSON.parse(run("SET ROLE authenticated; SET request.jwt.claim.sub='"+actor+"'; SELECT public.ordivex_stock_review('"+
    JSON.stringify(request).replaceAll("'","''")+"'::jsonb)"));
  const group=pid=>api({action:'inspect',ids:[pid]}).groups[0];
  const scan=()=>api({action:'scan'}).issues;
  const make=(action,id,pid,count)=>({action,id,pid,count,code:'P'+pid,revision:group(pid).revision,
    request:require('node:crypto').randomUUID(),proof:'Comptage de test'});
  const deny=fn=>assert.throws(fn);
  run(source);
  deny(scan);
  run(grant);
  deny(()=>api({action:'scan'},other));
  deny(()=>run("SET ROLE anon; SELECT public.ordivex_stock_review('{}')"));
  deny(()=>run("SET ROLE authenticated; SELECT * FROM ordivex_private.stock_maintenance_log"));
  run(`INSERT INTO products(id,code,name,status) SELECT i,'P'||i,'QA'||i,'active' FROM generate_series(9001,9004) i;
    INSERT INTO stock(id,"productId",quantity) VALUES (9101,9001,5),(9102,9001,9),(9103,NULL,3),(9104,9003,7);
    INSERT INTO lots(id,"productId",quantity,status) VALUES (9201,9001,5,'active'),(9202,9002,3,'active'),
      (9203,9003,4,'active'),(9204,NULL,3,'active');
    INSERT INTO movements(id,"productId",quantity) VALUES (9301,NULL,1);`);
  assert.equal(scan().length,4);
  let ticket={...make('duplicate',9102,9001,5),keep:9101};
  deny(()=>api({...ticket,keep:9102,id:9101,count:9}));
  deny(()=>api({...ticket,count:4}));
  deny(()=>api({...ticket,proof:''}));
  run('UPDATE lots SET "updatedAt"=123 WHERE id=9201');
  deny(()=>api(ticket));
  ticket.revision=group(9001).revision;
  assert.equal(api(ticket).ok,true);
  assert.equal(api(ticket).id,ticket.request);
  deny(()=>api({...ticket,count:9}));
  assert.equal(run("SELECT jsonb_array_length(source_row) FROM ordivex_private.stock_maintenance_log WHERE operation='duplicate'"),'2');
  assert.equal(group(9001).stocks.length,1);
  for (const [kind,id,pid,count] of [['stock',9103,9002,3],['lots',9204,9003,7],['movements',9301,9003,7]]) {
    const token=scan().find(r=>r.kind===kind).token;
    const req={...make('link',id,pid,count),kind,token};
    deny(()=>api({...req,code:'autre'}));
    deny(()=>api({...req,token:'inconnu'}));
    deny(()=>api({...req,count:0}));
    assert.equal(api(req).ok,true);
    assert.equal(api(req).ok,true);
  }
  assert.equal(group(9003).lots[1].status,'blocked');
  assert.equal(group(9003).stocks[0].quantity,7);
  assert.equal(scan().length,0);
  run(source);
  deny(scan);
  console.log('Maintenance OK. Droits, conflits, archivage, rattachements, isolement et reprises testés.');
};
