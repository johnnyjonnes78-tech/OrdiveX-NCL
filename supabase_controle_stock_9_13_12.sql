-- OrdiveX 9.13.12. Complément distinct pour UNE pharmacie, dans son SQL Editor.
-- Sauvegarder la base et chaque caisse avant maintenance. Le script ne corrige aucune ligne à l'installation.
-- L'accès est réservé aux sessions employé administrateur reconnues par la base.
-- Pour une ancienne base, indiquer si nécessaire l'UUID Supabase du poste de maintenance
-- dans le SET suivant. Habilitation de 2 h. Relancer avec la valeur vide pour la révoquer.
-- Ne jamais utiliser la clé API, le nom du poste ni un identifiant DEV_.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL ordivex.maintenance_uid='';
CREATE SCHEMA IF NOT EXISTS ordivex_private;
CREATE TABLE IF NOT EXISTS ordivex_private.stock_maintenance_access (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton), actor uuid, expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS ordivex_private.stock_maintenance_log (
  request_id uuid PRIMARY KEY, actor uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  request_hash bytea NOT NULL, operation text NOT NULL, target_id bigint NOT NULL, proof text NOT NULL,
  source_row jsonb NOT NULL, result jsonb NOT NULL
);
REVOKE ALL ON ordivex_private.stock_maintenance_access,ordivex_private.stock_maintenance_log FROM public,anon,authenticated;
ALTER TABLE ordivex_private.stock_maintenance_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE ordivex_private.stock_maintenance_log ENABLE ROW LEVEL SECURITY;
DO $grant$
DECLARE mgr uuid := nullif(btrim(current_setting('ordivex.maintenance_uid')),'')::uuid;
BEGIN
  IF mgr IS NOT NULL AND NOT EXISTS(SELECT FROM auth.users WHERE id=mgr) THEN
    RAISE EXCEPTION 'Poste de maintenance étranger à cette pharmacie';
  END IF;
  INSERT INTO ordivex_private.stock_maintenance_access(singleton,actor,expires_at)
    VALUES(true,mgr,clock_timestamp()+interval '2 hours')
    ON CONFLICT(singleton) DO UPDATE SET actor=excluded.actor,expires_at=excluded.expires_at;
END
$grant$;

-- Une révision couvre toutes les lignes du produit y compris les sorties concurrentes.
CREATE OR REPLACE FUNCTION ordivex_private.review_group(pid bigint) RETURNS jsonb
LANGUAGE sql STABLE SET search_path='' AS $group$
  SELECT jsonb_build_object('id',p.id,'code',p.code,'name',p.name,'status',p.status,
    'stocks',s.rows,'lots',l.rows,'revision',
    encode(sha256(convert_to(jsonb_build_array(p.id,p.code,p.status,s.rows,l.rows,m.changes)::text,'UTF8')),'hex'))
  FROM public.products p
  CROSS JOIN LATERAL (
    SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.id),'[]') AS rows
    FROM public.stock r WHERE r."productId"=p.id
  ) s
  CROSS JOIN LATERAL (
    SELECT coalesce(jsonb_agg(jsonb_build_object('id',r.id,'quantity',r.quantity,'lotNumber',r."lotNumber",
      'status',r.status,'location',to_jsonb(r)->>'location','expiryDate',r."expiryDate",'updatedAt',r."updatedAt")
      ORDER BY r.id),'[]') AS rows FROM public.lots r WHERE r."productId"=p.id
  ) l
  CROSS JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_array(r.id,r."updatedAt",r.quantity) ORDER BY r.id) AS changes
    FROM public.movements r WHERE r."productId"=p.id
  ) m
  WHERE p.id=pid;
$group$;
REVOKE ALL ON FUNCTION ordivex_private.review_group(bigint) FROM public,anon,authenticated;

CREATE OR REPLACE FUNCTION ordivex_private.review_stock(req jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' SET lock_timeout='3s' AS $body$
DECLARE
  caller uuid:=auth.uid(); allowed boolean:=false; disabled boolean:=false;
  action text:=req->>'action'; ready boolean:=to_regprocedure('public.ordivex_stock_apply(jsonb)') IS NOT NULL;
  pid bigint; sid bigint; src text; chosen bigint; expected integer; total bigint; code text;
  snapshot jsonb; originals jsonb; source_data jsonb; lines integer; answer jsonb;
  receipt ordivex_private.stock_maintenance_log%ROWTYPE;
  key_id uuid; fingerprint bytea; reason text; batch jsonb; revision bigint;
BEGIN
  IF caller IS NULL THEN RAISE EXCEPTION 'Session requise' USING ERRCODE='42501'; END IF;
  IF to_regclass('ordivex_private.terminals') IS NOT NULL THEN
    EXECUTE 'SELECT EXISTS(SELECT FROM ordivex_private.terminals WHERE user_id=$1 AND NOT enabled)'
      INTO disabled USING caller;
  END IF;
  IF to_regprocedure('ordivex_private.employee_context()') IS NOT NULL THEN
    EXECUTE 'SELECT coalesce(ordivex_private.employee_context()->>''role''=''admin'', false)' INTO allowed;
  END IF;
  IF disabled OR (NOT allowed AND NOT EXISTS(SELECT FROM ordivex_private.stock_maintenance_access
      WHERE actor=caller AND expires_at>clock_timestamp())) THEN
    RAISE EXCEPTION 'Accès administrateur de maintenance requis' USING ERRCODE='42501';
  END IF;

  IF action='scan' THEN
    WITH absent AS (
      SELECT 'stock' AS kind,id,quantity,"productId" AS old_id,to_jsonb(s) AS payload FROM public.stock s
      WHERE NOT EXISTS(SELECT FROM public.products p WHERE p.id=s."productId")
      UNION ALL
      SELECT 'lots',id,quantity,"productId",to_jsonb(l) FROM public.lots l
      WHERE NOT EXISTS(SELECT FROM public.products p WHERE p.id=l."productId")
      UNION ALL
      SELECT 'movements',id,quantity,"productId",to_jsonb(m) FROM public.movements m
      WHERE NOT EXISTS(SELECT FROM public.products p WHERE p.id=m."productId")
    ), issues AS (
      SELECT kind,id,jsonb_build_object('kind',kind,'id',id,'oldId',old_id,'quantity',quantity,
          'date',coalesce(payload->>'date',payload->>'receiptDate'),'lot',payload->>'lotNumber',
          'token',encode(sha256(convert_to(payload::text,'UTF8')),'hex')) AS item FROM absent
      UNION ALL
      SELECT 'duplicate',d.pid,jsonb_build_object('kind','duplicate','id',d.pid)
      FROM (SELECT "productId" AS pid FROM public.stock WHERE "productId" IS NOT NULL
            GROUP BY "productId" HAVING count(*)>1) d JOIN public.products p ON p.id=d.pid
    )
    SELECT coalesce(jsonb_agg(item ORDER BY kind,id),'[]') INTO batch FROM issues;
    RETURN jsonb_build_object('ready',ready,'issues',batch);
  END IF;
  IF action='inspect' THEN
    IF jsonb_typeof(req->'ids') IS DISTINCT FROM 'array' OR jsonb_array_length(req->'ids') NOT BETWEEN 1 AND 100
       THEN RAISE EXCEPTION 'Sélection invalide'; END IF;
    SELECT jsonb_agg(ordivex_private.review_group(v::bigint)) INTO batch FROM jsonb_array_elements_text(req->'ids') AS ids(v);
    RETURN jsonb_build_object('ready',ready,'groups',batch);
  END IF;
  IF action IS NULL OR action NOT IN ('duplicate','link') THEN RAISE EXCEPTION 'Action inconnue'; END IF;
  pid:=(req->>'pid')::bigint; sid:=(req->>'id')::bigint; expected:=(req->>'count')::integer;
  src:=req->>'kind'; key_id:=(req->>'request')::uuid; reason:=btrim(req->>'proof');
  IF pid IS NULL OR pid<=0 OR sid IS NULL OR sid<=0 OR key_id IS NULL OR expected IS NULL OR expected<0 OR
     coalesce(length(reason),0) NOT BETWEEN 6 AND 180 THEN RAISE EXCEPTION 'Dossier de correction incomplet'; END IF;
  fingerprint:=sha256(convert_to(req::text,'UTF8'));
  PERFORM pg_advisory_xact_lock(hashtextextended(key_id::text,1977));
  SELECT * INTO receipt FROM ordivex_private.stock_maintenance_log WHERE request_id=key_id;
  IF FOUND THEN
    IF receipt.actor<>caller OR receipt.request_hash<>fingerprint THEN RAISE EXCEPTION 'Requête modifiée'; END IF;
    RETURN receipt.result;
  END IF;
  PERFORM pg_advisory_xact_lock(pid);
  -- Protéger aussi les anciens clients qui ne prennent pas le verrou par produit.
  LOCK TABLE public.products,public.stock,public.lots,public.movements IN SHARE ROW EXCLUSIVE MODE NOWAIT;
  snapshot:=ordivex_private.review_group(pid);
  code:=snapshot->>'code';
  IF snapshot IS NULL OR snapshot->>'revision' IS DISTINCT FROM req->>'revision'
      OR nullif(btrim(code),'') IS NULL OR code IS DISTINCT FROM req->>'code'
      OR snapshot->>'status' IS DISTINCT FROM 'active'
      OR (SELECT count(*) FROM public.products WHERE lower(btrim(public.products.code))=lower(btrim(snapshot->>'code')))<>1
      THEN RAISE EXCEPTION 'Fiche ou stock modifié. Refaire le contrôle'; END IF;
  IF EXISTS(SELECT FROM public.lots WHERE "productId"=pid AND
    (quantity IS NULL OR quantity<0 OR (quantity>0 AND coalesce(status,'') NOT IN ('active','blocked','recalled'))))
    THEN RAISE EXCEPTION 'Lot invalide'; END IF;
  SELECT coalesce(sum(quantity) FILTER (WHERE status IN ('active','blocked','recalled')),0)
    INTO total FROM public.lots WHERE "productId"=pid;
  SELECT count(*) INTO lines FROM public.stock WHERE "productId"=pid;
  revision:=floor(extract(epoch FROM clock_timestamp())*1000)::bigint;
  IF action='duplicate' THEN
    -- Exactement deux lignes, aucune réservation ou tête de chaîne. L'opérateur
    -- saisit le solde compté et l'identifiant choisi. Ne jamais additionner.
    chosen:=(req->>'keep')::bigint;
    IF lines<>2 OR chosen IS NULL OR sid=chosen OR expected<>total OR
       NOT EXISTS(SELECT FROM public.stock WHERE id=chosen AND "productId"=pid AND quantity=expected) OR
       NOT EXISTS(SELECT FROM public.stock WHERE id=sid AND "productId"=pid AND quantity<>expected) OR
       EXISTS(SELECT FROM public.stock s WHERE "productId"=pid AND
          (quantity IS NULL OR quantity<0 OR coalesce(s."reservedQuantity",0)<>0 OR to_jsonb(s)->>'lastMovementId' IS NOT NULL))
       OR EXISTS(SELECT FROM pg_catalog.pg_constraint WHERE contype='f' AND confrelid='public.stock'::regclass)
       OR EXISTS(SELECT FROM pg_catalog.pg_trigger WHERE tgrelid='public.stock'::regclass AND NOT tgisinternal AND tgenabled<>'D')
       THEN RAISE EXCEPTION 'Doublon ambigu, réservé ou lié. Contrôle manuel requis'; END IF;
    originals:=snapshot->'stocks';
    -- L'archive des DEUX lignes fait partie de la transaction. Aucun changement
    -- de quantité sur le solde conservé. Une exception annule le retrait.
    DELETE FROM public.stock WHERE id=sid AND "productId"=pid RETURNING to_jsonb(stock) INTO source_data;
    IF NOT FOUND THEN RAISE EXCEPTION 'Doublon absent'; END IF;
    UPDATE public.stock SET "updatedAt"=greatest(coalesce("updatedAt",0)+1,revision) WHERE id=chosen AND "productId"=pid;
  ELSE
    IF src IS NULL OR src NOT IN ('stock','lots','movements') OR lines>1 THEN RAISE EXCEPTION 'Référence ambiguë'; END IF;
    EXECUTE format('SELECT to_jsonb(r) FROM public.%I r WHERE r.id=$1 AND NOT EXISTS
      (SELECT FROM public.products p WHERE p.id=r."productId") FOR UPDATE',src) INTO source_data USING sid;
    IF source_data IS NULL OR encode(sha256(convert_to(source_data::text,'UTF8')),'hex') IS DISTINCT FROM req->>'token'
        OR (source_data->>'quantity') IS NULL THEN RAISE EXCEPTION 'Ligne modifiée ou déjà rattachée'; END IF;
    originals:=source_data;
    IF src='stock' THEN
      IF lines<>0 OR expected<>(source_data->>'quantity')::int OR total<>expected OR
          coalesce((source_data->>'reservedQuantity')::int,0)<>0 OR source_data->>'lastMovementId' IS NOT NULL OR
          (expected=0 AND NOT EXISTS(SELECT FROM public.lots WHERE "productId"=pid))
        THEN RAISE EXCEPTION 'Aucun rattachement certain du solde aux lots'; END IF;
    ELSIF src='lots' THEN
      IF lines<>1 OR coalesce(source_data->>'status','') NOT IN ('active','blocked','recalled') OR
        (source_data->>'quantity')::int<=0 OR total+(source_data->>'quantity')::int<>expected OR
        NOT EXISTS(SELECT FROM public.stock WHERE "productId"=pid AND quantity=expected)
        THEN RAISE EXCEPTION 'Lot incompatible avec le solde compté'; END IF;
    ELSE
      IF source_data->>'stockBefore' IS NOT NULL OR source_data->>'stockAfter' IS NOT NULL OR
        source_data->>'previousMovementId' IS NOT NULL OR
        EXISTS(SELECT FROM public.stock s WHERE to_jsonb(s)->>'lastMovementId'=sid::text) OR
        EXISTS(SELECT FROM public.movements m WHERE to_jsonb(m)->>'previousMovementId'=sid::text) OR
        expected<>total OR NOT EXISTS(SELECT FROM public.stock WHERE "productId"=pid AND quantity=expected)
        THEN RAISE EXCEPTION 'Historique lié ou solde non vérifié'; END IF;
    END IF;
    IF src='lots' THEN
      UPDATE public.lots SET "productId"=pid,"updatedAt"=greatest(coalesce("updatedAt",0)+1,revision),
        status=CASE WHEN status='recalled' THEN 'recalled' ELSE 'blocked' END WHERE id=sid;
    ELSE
      EXECUTE format('UPDATE public.%I SET "productId"=$1,"updatedAt"=greatest(coalesce("updatedAt",0)+1,$2)
        WHERE id=$3',src) USING pid,revision,sid;
    END IF;
  END IF;
  GET DIAGNOSTICS lines=ROW_COUNT;
  IF lines<>1 OR (SELECT count(*) FROM public.stock WHERE "productId"=pid)<>1 OR
      NOT EXISTS(SELECT FROM public.stock WHERE "productId"=pid AND quantity=expected)
    THEN RAISE EXCEPTION 'Mise à jour non confirmée'; END IF;
  answer:=jsonb_build_object('id',key_id,'pid',pid,'ok',true);
  INSERT INTO ordivex_private.stock_maintenance_log(request_id,actor,request_hash,operation,target_id,proof,source_row,result)
    VALUES(key_id,caller,fingerprint,action,pid,reason,originals,answer);
  RETURN answer;
END
$body$;
REVOKE ALL ON FUNCTION ordivex_private.review_stock(jsonb) FROM PUBLIC,anon,authenticated;
GRANT USAGE ON SCHEMA ordivex_private TO authenticated;
GRANT EXECUTE ON FUNCTION ordivex_private.review_stock(jsonb) TO authenticated;
CREATE OR REPLACE FUNCTION public.ordivex_stock_review(p_request jsonb)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path='' AS $api$
  SELECT ordivex_private.review_stock(p_request);
$api$;
REVOKE ALL ON FUNCTION public.ordivex_stock_review(jsonb) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ordivex_stock_review(jsonb) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
