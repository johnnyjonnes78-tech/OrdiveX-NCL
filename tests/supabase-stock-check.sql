-- Réservé au projet de test après migration. Aucune ligne de test ne doit subsister.
-- Arrêter le pilote si un des contrôles échoue. Ne pas retirer le ROLLBACK.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';
-- Réservé à la session SQL du propriétaire. Le poste QA doit avoir été
-- explicitement enregistré. L'identité simulée est locale à cette transaction.
DO $test_identity$
DECLARE
  registered uuid;
BEGIN
  SELECT user_id INTO STRICT registered FROM ordivex_private.terminals
    WHERE enabled AND label = 'QA-9.13.8';
  PERFORM set_config('request.jwt.claim.sub', registered::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub',registered,'role','authenticated')::text, true);
END;
$test_identity$;
SET LOCAL ROLE authenticated;

DO $test$
DECLARE
  prefix text := replace(gen_random_uuid()::text, '-', '');
  pid bigint := 3000000000000000 + floor(random()*100000000000000)::bigint;
  sid bigint := 4503599627370496 + pid;
  ts bigint := floor(extract(epoch FROM clock_timestamp())*1000)::bigint;
  entry jsonb;
  op jsonb;
  response jsonb;
  first_movement bigint := pid + 2;
  sale_id bigint;
  qty integer;
  q integer;
  i integer;
  inventory_doc jsonb;
  gap_failure text;
  plain_failure text;
BEGIN
  IF EXISTS (SELECT 1 FROM public.stock GROUP BY "productId" HAVING count(*)>1 OR "productId" IS NULL)
  THEN RAISE EXCEPTION 'Identifiants stock invalides ou en double'; END IF;

  entry := jsonb_build_object('id',prefix,'absolute','[]'::jsonb,'changes',jsonb_build_array(
    jsonb_build_object('table','products','base',null,'row',jsonb_build_object(
      'id',pid,'code','TEST-'||prefix,'name','Test transactionnel','status','active','updatedAt',ts)),
    jsonb_build_object('table','stock','base',null,'row',jsonb_build_object(
      'id',sid,'productId',pid,'quantity',10,'lastMovementId',first_movement,'updatedAt',ts)),
    jsonb_build_object('table','movements','base',null,'row',jsonb_build_object(
      'id',first_movement,'productId',pid,'type','ENTRY','quantity',10,'stockBefore',0,'stockAfter',10,'updatedAt',ts)),
    jsonb_build_object('table','lots','base',null,'row',jsonb_build_object(
      'id',pid+1,'productId',pid,'lotNumber','TEST','status','active','location','rayon','quantity',10,'updatedAt',ts))
  ));
  response := public.ordivex_stock_apply(entry);
  IF response IS DISTINCT FROM public.ordivex_stock_apply(entry) THEN RAISE EXCEPTION 'Reprise entrée'; END IF;

  -- Inventaire physique avec écart et inventaire sans ajustement. Annuler
  -- ces essais avant les ventes pour réutiliser le solde initial.
  inventory_doc := jsonb_build_object('table','inventories','base',null,'row',jsonb_build_object(
    'id',pid+40,'date','2026-12-18','datetime','2026-12-18T10:00:00Z','status','validated_adjusted',
    'type','full','scope','Test','productsCount',1,'gapsCount',1,'gapsValue',-2,
    'items',jsonb_build_array(jsonb_build_object('id',pid,'systemQty',10,'physicalQty',8)), 'updatedAt',ts));
  BEGIN
    op:=jsonb_build_object('id',replace(gen_random_uuid()::text,'-',''),'absolute',jsonb_build_array(pid),
      'changes',jsonb_build_array(inventory_doc,
        jsonb_build_object('table','lots','base',jsonb_build_object('quantity',10,'status','active','location','rayon'),
          'row',jsonb_build_object('id',pid+1,'productId',pid,'quantity',8,'status','active','location','rayon','updatedAt',ts+1)),
        jsonb_build_object('table','stock','base',jsonb_build_object('quantity',10,'lastMovementId',first_movement),
          'row',jsonb_build_object('id',sid,'productId',pid,'quantity',8,'lastMovementId',pid+41,'updatedAt',ts+1)),
        jsonb_build_object('table','movements','base',null,'row',jsonb_build_object(
          'id',pid+41,'productId',pid,'type','EXIT','quantity',-2,'stockBefore',10,'stockAfter',8,'updatedAt',ts+1)),
        jsonb_build_object('table','inventoryAdjustments','base',null,'row',jsonb_build_object(
          'id',pid+42,'inventoryId',pid+40,'productId',pid,'oldQty',10,'newQty',8,'gap',-2,
          'reason','Test','time','10:00','updatedAt',ts+1))));
    response:=public.ordivex_stock_apply(op);
    IF response IS DISTINCT FROM public.ordivex_stock_apply(op)
      OR (SELECT quantity FROM public.stock WHERE id=sid) IS DISTINCT FROM 8
      OR NOT EXISTS(SELECT 1 FROM public.inventories WHERE id=pid+40 AND "gapsCount"=1 AND jsonb_array_length(items)=1)
      OR NOT EXISTS(SELECT 1 FROM public."inventoryAdjustments" WHERE "inventoryId"=pid+40 AND gap=-2
        AND "oldQty"=10 AND "newQty"=8) THEN RAISE EXCEPTION 'Écart inventaire non conservé'; END IF;
    RAISE SQLSTATE 'ZX002';
  EXCEPTION WHEN SQLSTATE 'ZX002' THEN NULL;
    WHEN OTHERS THEN gap_failure:=SQLERRM;
  END;
  BEGIN
    inventory_doc:=jsonb_set(inventory_doc,'{row,status}','"validated_only"');
    op:=jsonb_build_object('id',replace(gen_random_uuid()::text,'-',''),'absolute','[]'::jsonb,
      'changes',jsonb_build_array(inventory_doc));
    response:=public.ordivex_stock_apply(op);
    IF response IS DISTINCT FROM public.ordivex_stock_apply(op)
      OR NOT EXISTS(SELECT 1 FROM public.inventories WHERE id=pid+40 AND status='validated_only')
      OR (SELECT quantity FROM public.stock WHERE id=sid) IS DISTINCT FROM 10
      THEN RAISE EXCEPTION 'Inventaire seul non conservé'; END IF;
    RAISE SQLSTATE 'ZX002';
  EXCEPTION WHEN SQLSTATE 'ZX002' THEN NULL;
    WHEN OTHERS THEN plain_failure:=SQLERRM;
  END;
  IF gap_failure IS NOT NULL OR plain_failure IS NOT NULL THEN
    RAISE EXCEPTION 'Inventaires / % / %', coalesce(gap_failure,'OK'),coalesce(plain_failure,'OK');
  END IF;

  -- Les deux postes ont lu le même solde et le même mouvement précédent.
  FOR i IN 1..2 LOOP
    qty := i+2;
    sale_id := pid+10*i;
    op := jsonb_build_object('id', replace(gen_random_uuid()::text,'-',''),'absolute','[]'::jsonb,'changes',jsonb_build_array(
      jsonb_build_object('table','sales','base',null,'row',jsonb_build_object(
        'id',sale_id,'status','completed','total',qty,'updatedAt',ts+i)),
      jsonb_build_object('table','lots','base',jsonb_build_object('quantity',10,'status','active','location','rayon'),
         'row',jsonb_build_object('id',pid+1,'productId',pid,'quantity',10-qty,'location','rayon','status','active','updatedAt',ts+i)),
      jsonb_build_object('table','stock','base',jsonb_build_object('quantity',10,'lastMovementId',first_movement),
         'row',jsonb_build_object('id',sid,'productId',pid,'quantity',10-qty,'lastMovementId',sale_id+1,'updatedAt',ts+i)),
      jsonb_build_object('table','movements','base',null,'row',jsonb_build_object(
         'id',sale_id+1,'type','EXIT','productId',pid,'quantity',-qty,'stockBefore',10,'stockAfter',10-qty,'updatedAt',ts+i)),
      jsonb_build_object('table','saleItems','base',null,'row',jsonb_build_object(
         'id',sale_id+2,'saleId',sale_id,'productId',pid,'quantity',qty,'lotId',pid+1,'updatedAt',ts+i))
    ));
    response := public.ordivex_stock_apply(op);
    IF response IS DISTINCT FROM public.ordivex_stock_apply(op) THEN RAISE EXCEPTION 'Reprise vente'; END IF;
  END LOOP;
  SELECT quantity INTO q FROM public.stock WHERE "productId"=pid;
  IF q IS DISTINCT FROM 3 OR (SELECT quantity FROM public.lots WHERE id=pid+1) IS DISTINCT FROM 3
    OR (SELECT count(*) FROM public.movements WHERE "productId"=pid) <> 3
    OR (SELECT count(*) FROM public."saleItems" WHERE "productId"=pid) <> 2
    OR (SELECT count(*) FROM public.sales WHERE id IN (pid+10,pid+20)) <> 2
    THEN RAISE EXCEPTION 'Échec du rapprochement'; END IF;
  RAISE NOTICE 'Test OK. Solde 3, lot 3, deux tickets et trois mouvements.';
END;
$test$;
ROLLBACK;
