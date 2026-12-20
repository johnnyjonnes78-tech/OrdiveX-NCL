// Générateur local du cas des deux inventaires. Aucune connexion réseau.
// Les sorties contiennent des données privées. Ne pas les placer dans le site.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const hash = input => require('node:crypto').createHash('sha256').update(input).digest('hex');
const checksum = value => hash(JSON.stringify(value));
const positive = n => Number.isSafeInteger(n) && n > 0;
const columns = ['id','code','name','dci','brand','category','form','salePrice','purchasePrice',
  'requiresPrescription','minStock','status','unit','expiryDate','updatedAt'];
const expectedChecksum = 'ed8c9340ab96d5c7d912a410de4f1ca0108fe11cea8c6be2865b9b000785511e';
const projectRef = 'aujeuutpfzipmljxihtt';
const approvedTerminal = 'f4ffde36e3693286e63004e817793e8464dca248af4ffff0bbadfdfe837b3012';

function prepare(file, terminalHash=approvedTerminal) {
  assert.match(terminalHash,/^[a-f0-9]{64}$/);
  const {data,format,checksum:original} = JSON.parse(fs.readFileSync(file,'utf8'));
  assert.ok(format==='ordivex-sha256-v1' && original===expectedChecksum);
  const actual = checksum(Object.keys(data).sort().map(key=>[key,data[key].length,
    Array.from({length:Math.ceil(data[key].length/4096)},(_,i)=>checksum(data[key].slice(i*4096,(i+1)*4096)))]));
  assert.equal(actual,expectedChecksum);
  const project = 'https://'+projectRef+'.supabase.co';
  assert.ok(data.settings.find(s=>s.key==='supabase_url')?.value===project);
  const queue = data.syncQueue.filter(q=>q.status==='stock_pending').sort((a,b)=>a.id.localeCompare(b.id));
  assert.equal(queue.length,3);
  assert.ok(queue.every(q=>q.project===project && /^[a-f0-9]{32}$/.test(q.operation.id)));
  const changes = queue.flatMap(q=>q.operation.changes);
  const products = changes.filter(c=>c.table==='products').map(({row,base})=>{
    const local=data.products.find(p=>p.id===row.id);
    assert.ok(positive(row.id) && positive(base.version) && local?._serverVersion===base.version);
    assert.ok(row.status==='active' && row.code && row.name && row.updatedAt>base.version);
    assert.ok(columns.every(key=>key==='updatedAt'||row[key]===local[key]));
    assert.ok(Object.keys(row).every(key=>columns.includes(key)));
    // Reprendre uniquement les champs du catalogue local. Le ticket d'origine
    // doit pouvoir modifier cette base et avancer lui-même la révision.
    return Object.fromEntries(columns.map(key=>[key,key==='updatedAt'?base.version:row[key]]));
  }).sort((a,b)=>a.id-b.id);
  assert.equal(products.length,35);
  assert.equal(new Set(products.map(p=>p.id)).size,35);
  assert.equal(new Set(products.map(p=>p.code.trim().toLowerCase())).size,35);
  const document = JSON.stringify(products,null,2);
  assert.ok(!document.includes('$fiches$') && !document.includes('$reprise$'));
  const names = columns.map(k=>'"'+k+'"').join(', ');
  const header = '-- OrdiveX · Projet '+projectRef+' uniquement · copie du 19/12/2026 à 16 h 37 UTC\n';
  const insert = header+`-- Exécuter ce fichier entier une seule fois, sur la pharmacie de la console.
-- Écriture limitée à 35 fiches absentes. Ni quantité, ni mouvement, ni autorisation.
-- Si un contrôle échoue, tout est annulé. Ne pas enlever les contrôles.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='20s';
SET LOCAL search_path=pg_catalog;
LOCK TABLE ordivex_private.terminals IN SHARE MODE NOWAIT;
LOCK TABLE public.products, public.stock, public.lots, public.movements,
  public.inventories, public."inventoryAdjustments", ordivex_private.stock_operations
  IN SHARE ROW EXCLUSIVE MODE NOWAIT;
DO $reprise$
DECLARE
  source_json CONSTANT text := $fiches$${document}$fiches$;
  inserted_count integer;
  relation regclass;
BEGIN
  IF encode(sha256(convert_to(replace(source_json,chr(13),''),'UTF8')),'hex') <> '${hash(document)}' THEN
    RAISE EXCEPTION 'Fichier incomplet ou modifié. Reprise annulée.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM ordivex_private.terminals WHERE enabled AND
      encode(sha256(convert_to(user_id::text,'UTF8')),'hex') = '${terminalHash}')
     OR to_regprocedure('public.ordivex_stock_apply(jsonb)') IS NULL THEN
    RAISE EXCEPTION 'Projet, poste ou fonction de stock non reconnu. Reprise annulée.';
  END IF;
  FOREACH relation IN ARRAY ARRAY['public.products','public.stock','public.lots','public.movements',
      'public.inventories','public."inventoryAdjustments"','ordivex_private.stock_operations']::regclass[] LOOP
    IF row_security_active(relation) THEN
      RAISE EXCEPTION 'Visibilité incomplète sur la base. Reprise annulée.';
    END IF;
  END LOOP;
  IF EXISTS(SELECT FROM public.products) OR EXISTS(SELECT FROM public.stock)
      OR EXISTS(SELECT FROM public.lots) OR EXISTS(SELECT FROM public.movements)
      OR EXISTS(SELECT FROM public.inventories) OR EXISTS(SELECT FROM public."inventoryAdjustments")
      OR EXISTS(SELECT FROM ordivex_private.stock_operations) THEN
    RAISE EXCEPTION 'La base contient déjà des fiches ou des opérations. Aucune reprise.';
  END IF;
  INSERT INTO public.products (${names})
    SELECT ${names} FROM jsonb_populate_recordset(NULL::public.products,source_json::jsonb);
  GET DIAGNOSTICS inserted_count = ROW_COUNT;
  IF inserted_count<>35 OR (SELECT count(*) FROM public.products)<>35
      OR EXISTS(SELECT FROM jsonb_array_elements(source_json::jsonb) AS f(item)
        WHERE NOT EXISTS(SELECT FROM public.products p WHERE p.id=(item->>'id')::bigint AND to_jsonb(p) @> item))
      OR EXISTS(SELECT FROM public.stock) OR EXISTS(SELECT FROM public.lots)
      OR EXISTS(SELECT FROM public.movements) OR EXISTS(SELECT FROM ordivex_private.stock_operations) THEN
    RAISE EXCEPTION 'Contrôle des 35 fiches non conforme. Reprise annulée.';
  END IF;
END
$reprise$;
SELECT count(*) AS fiches_inserees, (SELECT count(*) FROM public.stock) AS soldes_avant_envoi,
  (SELECT count(*) FROM ordivex_private.stock_operations) AS operations_avant_envoi
FROM public.products;
COMMIT;
`;
  const expected = products.map(p=>{
    const s=data.stock.find(q=>q.productId===p.id);
    const l=data.lots.find(q=>q.productId===p.id);
    const m=data.movements.find(q=>q.productId===p.id);
    assert.ok([s.id,l.id,m.id,s.quantity].every(positive));
    assert.ok(['active','blocked'].includes(l.status) && s.quantity===l.quantity && s.quantity===m.quantity &&
      s.lastMovementId===m.id && m.stockBefore===0 && m.stockAfter===s.quantity);
    return '('+[p.id,s.id,l.id,m.id,s.quantity,"'"+l.status+"'","'"+hash(p.code)+"'"].join(',')+')';
  }).join(',\n    ');
  const receipts = queue.map(q=>"'"+q.operation.id+"'").join(',');
  const verify = header+`-- Après la synchronisation de la caisse. Lecture seule. Ne pas ressaisir les quantités.
-- Résultat attendu pour ces 35 produits, avant toute nouvelle opération
-- 35 fiches, 3 reçus, 35 soldes, 152 unités, 35 lots, 152 unités dont 1 bloquée,
-- 35 mouvements, 2 inventaires, 35 ajustements, 0 écart.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='15s';
WITH attendu(pid,sid,lid,mid,qty,statut,empreinte) AS (
  VALUES
    ${expected}
), controles AS (
  SELECT a.pid, p.id IS NOT NULL AS presente,
    p.id IS NOT NULL AND encode(sha256(convert_to(p.code,'UTF8')),'hex')=a.empreinte
      AND s.quantity=a.qty AND s."lastMovementId"=a.mid
      AND l.quantity=a.qty AND l.status=a.statut
      AND m.quantity=a.qty AND m."stockBefore"=0 AND m."stockAfter"=a.qty AS conforme
  FROM attendu a LEFT JOIN public.products p ON p.id=a.pid
    LEFT JOIN public.stock s ON s.id=a.sid AND s."productId"=a.pid
    LEFT JOIN public.lots l ON l.id=a.lid AND l."productId"=a.pid
    LEFT JOIN public.movements m ON m.id=a.mid AND m."productId"=a.pid
), soldes AS (SELECT s.* FROM public.stock s JOIN attendu a ON a.pid=s."productId"),
lots AS (SELECT l.* FROM public.lots l JOIN attendu a ON a.pid=l."productId")
SELECT count(*) FILTER(WHERE presente) AS fiches,
  (SELECT count(*) FROM ordivex_private.stock_operations WHERE id IN (${receipts})) AS operations_recues,
  (SELECT count(*) FROM soldes) AS soldes, (SELECT coalesce(sum(quantity),0) FROM soldes) AS unites,
  (SELECT count(*) FROM lots) AS lots, (SELECT coalesce(sum(quantity),0) FROM lots) AS unites_lots,
  (SELECT coalesce(sum(quantity),0) FROM lots WHERE status='blocked') AS unites_bloquees,
  (SELECT count(*) FROM public.movements m JOIN attendu a ON a.pid=m."productId") AS mouvements,
  (SELECT count(*) FROM public.inventories WHERE id IN (${data.inventories.map(r=>r.id).join(',')})) AS inventaires,
  (SELECT count(*) FROM public."inventoryAdjustments" WHERE id IN (${data.inventoryAdjustments.map(r=>r.id).join(',')})) AS ajustements,
  count(*) FILTER(WHERE conforme IS NOT TRUE) AS produits_en_ecart
FROM controles;
COMMIT;
`;
  assert.ok([...data.inventories,...data.inventoryAdjustments].every(x=>positive(x.id)));
  return {insert,verify};
}
module.exports = { prepare };
if (require.main===module) {
  const file = path.resolve(process.argv[2]);
  const dir = path.join(path.dirname(file),'OrdiveX_reprise_35_2026-12-19');
  const scripts = prepare(file);
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  for (const [name,source] of [['01_reprise_35_fiches.sql',scripts.insert],['02_controle_apres_envoi.sql',scripts.verify]]) {
    const target=path.join(dir,name);
    if (!fs.existsSync(target)) fs.writeFileSync(target,source,{flag:'wx',mode:0o600});
    assert.ok(fs.readFileSync(target,'utf8')===source);
    console.log(name,Buffer.byteLength(source),'octets vérifiés');
  }
}
