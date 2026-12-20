// Rejeu facultatif dans le cluster jetable local. Ne jamais afficher de ligne de la sauvegarde.
'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');
const digest = value => require('node:crypto').createHash('sha256').update(JSON.stringify(value)).digest('hex');
const packed = value => "convert_from(decode('" + Buffer.from(JSON.stringify(value)).toString('base64') + "','base64'),'UTF8')::jsonb";

module.exports = function replay(run, read, uid, file) {
  let stage = 'lecture';
  try {
    const { data, checksum } = JSON.parse(fs.readFileSync(file,'utf8'));
    assert.equal(checksum, digest(Object.keys(data).sort().map(key=>[key,data[key].length,
      Array.from({length:Math.ceil(data[key].length/4096)},(_,i)=>digest(data[key].slice(i*4096,(i+1)*4096)))])));
    const ops = data.syncQueue.filter(q=>q.status==='stock_pending').sort((a,b)=>a.id.localeCompare(b.id)).map(q=>q.operation);
    assert.deepEqual(ops.map(o=>o.changes.length),[171,1,6]);
    const rows = ops.flatMap(op=>op.changes.filter(c=>c.table==='products').map(c=>({...c.row,updatedAt:c.base.version})));
    assert.equal(rows.length,35);
    const seed = list => 'INSERT INTO public.products SELECT * FROM jsonb_populate_recordset(NULL::public.products,'+packed(list)+');';
    const login = "SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub='"+uid+"';";
    const apply = op => 'SELECT public.ordivex_stock_apply('+packed(op)+') IS NOT NULL;';
    const first = apply(ops[0]);
    const init = 'BEGIN; SET LOCAL log_min_error_statement = panic;';
    for (const [label,list] of [
      ['fiche absente',rows.slice(1)],
      ['version nulle',[{...rows[0],updatedAt:null},...rows.slice(1)]],
      ['version différente',[{...rows[0],updatedAt:rows[0].updatedAt+1},...rows.slice(1)]]
    ]) {
      stage = label;
      let rejected = false;
      try { run(init+seed(list)+login+first+'ROLLBACK;'); }
      catch(e) { if (!/Document absent ou modifi.*\(products\)/i.test(e.message)) throw e; rejected = true; }
      assert.ok(rejected);
      console.log('Refus products reproduit et transaction annulée pour',label);
    }
    stage = 'contrôle en lecture seule';
    const diagnostic = read('diagnostic_caisse_19_decembre_lecture_seule.sql');
    assert.equal(run(diagnostic),'0|35|0|0|0|0|0|0|0|0|0|0|0|0');
    const check = diagnostic.replace('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;','').replace('COMMIT;','ROLLBACK;');
    assert.equal(run(init+seed(rows)+check),'35|0|0|0|0|0|0|35|0|0|0|0|0|0');
    stage = 'double rejeu';
    const batch = login+ops.map(apply).join('')+'RESET ROLE;';
    const totals = `SELECT count(*) FROM ordivex_private.stock_operations;
      SELECT count(*),sum(stock.quantity) FROM stock JOIN products p ON p.id=stock."productId";
      SELECT count(*),sum(quantity),sum(quantity) FILTER (WHERE lots.status='blocked') FROM lots;
      SELECT count(*),sum(quantity) FROM movements;
      SELECT count(*) FROM inventories;
      SELECT count(*) FROM "inventoryAdjustments";`;
    const expected=['t','t','t','3','35|152','35|152|1','35|152','2','35'];
    stage = 'contrôles de reprise';
    const {prepare}=require('./prepare-catalog-recovery.cjs');
    const {insert,verify}=prepare(file,require('node:crypto').createHash('sha256').update(uid).digest('hex'));
    const beginInside = script => script.replace('BEGIN;','').replace('COMMIT;','');
    const recovery = beginInside(insert)+'RESET search_path;';
    const verifyInside = verify.replace('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;','').replace('COMMIT;','');
    // L'unique solde fictif de newpharmacy ne doit pas autoriser la reprise.
    const empty=init+'DELETE FROM public.stock WHERE id=101 AND "productId"=42 AND quantity=27;';
    const blocked=(sql,reason)=>{
      try { run(sql+'ROLLBACK;'); } catch(e) { if (!reason.test(e.message)) throw e; return; }
      throw Error('Protection absente');
    };
    blocked(init+recovery,/base contient/);
    blocked(empty+beginInside(prepare(file).insert),/non reconnu/);
    blocked(empty+recovery.replace('"code":','"code" :'),/Fichier incomplet/);
    blocked(empty+recovery+recovery,/base contient/);
    assert.equal(run(verify),'0|0|0|0|0|0|0|0|0|0|35');
    assert.equal(run(empty+recovery+'ROLLBACK;'),'35|0|0');
    console.log('Protections OK pour mauvais projet, base occupée, copie altérée et seconde exécution');
    stage = 'double rejeu après reprise';
    const result=run(empty+recovery+batch+totals+verifyInside+batch+totals+verifyInside+'ROLLBACK;').split(/\r?\n/);
    expected.push('35|3|35|152|35|152|1|35|2|35|0');
    assert.deepEqual(result,['35|0|0'].concat(expected,expected));
    assert.equal(run('SELECT count(*) FROM ordivex_private.stock_operations'),'0');
    console.log('Rejeu x2 OK, 3 reçus, 35 soldes, 152 unités dont 1 bloquée, 35 mouvements, 2 inventaires. Base temporaire annulée.');
  } catch(e) {
    const hint = String(e.message).match(/(?:ERROR|ERREUR):\s*(?:column "[a-zA-Z_]+"|[a-zA-ZÀ-ÿ ]{1,60})/i);
    throw new Error('Rejeu interrompu, étape '+stage+' ('+(hint?.[0] || e.code || 'erreur')+')');
  }
};
