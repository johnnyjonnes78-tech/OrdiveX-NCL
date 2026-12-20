-- OrdiveX 9.13.8. Exécuter uniquement sur le projet de test après sauvegarde.
-- La migration s'arrête sans modifier les quantités si des doublons existent.
BEGIN;
SET LOCAL lock_timeout = '2s';

-- Étape 3. Refuser la publication de la fonction sur un projet encore ouvert.
DO $guard$
DECLARE
  name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['products','stock','lots','movements'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
        WHERE p.polrelid = format('public.%I',name)::regclass AND c.relrowsecurity
          AND p.polname = 'ordivex_terminal' AND NOT p.polpermissive) THEN
      RAISE EXCEPTION 'Activer les accès des postes avant la migration du stock';
    END IF;
    EXECUTE format('REVOKE DELETE, TRUNCATE ON public.%I FROM authenticated',name);
    -- Protection contre les anciens envois directs de lignes via la Data API.
    -- Le paramètre local de la fonction ne remplace pas le contrôle du poste.
    EXECUTE format('DROP POLICY IF EXISTS ordivex_stock_insert ON public.%I',name);
    EXECUTE format('DROP POLICY IF EXISTS ordivex_stock_update ON public.%I',name);
    EXECUTE format($policy$CREATE POLICY ordivex_stock_insert ON public.%I AS RESTRICTIVE
      FOR INSERT TO authenticated WITH CHECK (current_setting('ordivex.stock_apply', true) = 'on')$policy$,name);
    EXECUTE format($policy$CREATE POLICY ordivex_stock_update ON public.%I AS RESTRICTIVE
      FOR UPDATE TO authenticated USING (current_setting('ordivex.stock_apply', true) = 'on')
      WITH CHECK (current_setting('ordivex.stock_apply', true) = 'on')$policy$,name);
  END LOOP;
END;
$guard$;

ALTER TABLE public.stock
  ADD COLUMN IF NOT EXISTS "lastMovementId" bigint;

ALTER TABLE public.movements
  ADD COLUMN IF NOT EXISTS "stockBefore" integer,
  ADD COLUMN IF NOT EXISTS "previousMovementId" bigint,
  ADD COLUMN IF NOT EXISTS "stockAfter" integer,
  ADD COLUMN IF NOT EXISTS "subType" text,
  ADD COLUMN IF NOT EXISTS "lotNumber" text,
  ADD COLUMN IF NOT EXISTS reference text,
  ADD COLUMN IF NOT EXISTS note text,
  ADD COLUMN IF NOT EXISTS "invoiceRef" text;

ALTER TABLE public.lots
  ADD COLUMN IF NOT EXISTS "invoiceId" bigint,
  ADD COLUMN IF NOT EXISTS "invoiceRef" text,
  ADD COLUMN IF NOT EXISTS location text,
  ADD COLUMN IF NOT EXISTS "initialQuantity" integer,
  ADD COLUMN IF NOT EXISTS "purchasePrice" numeric,
  ADD COLUMN IF NOT EXISTS "salePrice" numeric;

ALTER TABLE public."saleItems"
  ADD COLUMN IF NOT EXISTS "lotAllocations" jsonb,
  ADD COLUMN IF NOT EXISTS "stockUnitFactor" integer,
  ADD COLUMN IF NOT EXISTS "saleMode" text,
  ADD COLUMN IF NOT EXISTS "lotNumber" text;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS "paymentDetails" jsonb;

-- Les inventaires sont enregistrés en même temps que leurs ajustements.
-- Le schéma historique ne comportait pas le détail saisi à la caisse.
ALTER TABLE public.inventories
  ADD COLUMN IF NOT EXISTS datetime text,
  ADD COLUMN IF NOT EXISTS type text,
  ADD COLUMN IF NOT EXISTS scope text,
  ADD COLUMN IF NOT EXISTS "productsCount" integer,
  ADD COLUMN IF NOT EXISTS "gapsCount" integer,
  ADD COLUMN IF NOT EXISTS "gapsValue" numeric,
  ADD COLUMN IF NOT EXISTS items jsonb;
ALTER TABLE public."inventoryAdjustments"
  ADD COLUMN IF NOT EXISTS "time" text,
  ADD COLUMN IF NOT EXISTS "oldQty" integer,
  ADD COLUMN IF NOT EXISTS "newQty" integer,
  ADD COLUMN IF NOT EXISTS gap integer,
  ADD COLUMN IF NOT EXISTS reason text;

DO $inventory_access$
DECLARE
  name text;
  target regclass;
BEGIN
  FOREACH name IN ARRAY ARRAY['inventories','inventoryAdjustments'] LOOP
    target:=format('public.%I',name)::regclass;
    IF NOT EXISTS (SELECT 1 FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid
      WHERE p.polrelid=target AND c.relrowsecurity AND p.polname='ordivex_terminal'
        AND NOT p.polpermissive) THEN RAISE EXCEPTION 'Accès du poste absent sur %',name; END IF;
    -- N'ajouter de règle permissive que si le projet n'en avait aucune.
    -- Les règles métier existantes restent en vigueur sur les autres projets.
    IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid=target AND polpermissive) THEN
      EXECUTE format('CREATE POLICY ordivex_inventory_read ON %s FOR SELECT TO authenticated
        USING ((SELECT ordivex_private.terminal_allowed()))',target);
      EXECUTE format('CREATE POLICY ordivex_inventory_create ON %s FOR INSERT TO authenticated
        WITH CHECK ((SELECT ordivex_private.terminal_allowed()))',target);
    END IF;
    EXECUTE format('GRANT SELECT, INSERT ON %s TO authenticated',target);
    EXECUTE format('REVOKE DELETE, UPDATE, TRUNCATE ON %s FROM authenticated',target);
    EXECUTE format('DROP POLICY IF EXISTS ordivex_inventory_rpc ON %s',target);
    EXECUTE format($policy$CREATE POLICY ordivex_inventory_rpc ON %s AS RESTRICTIVE
      FOR INSERT TO authenticated WITH CHECK (current_setting('ordivex.stock_apply',true)='on')$policy$,target);
  END LOOP;
END;
$inventory_access$;

CREATE UNIQUE INDEX IF NOT EXISTS ordivex_stock_product ON public.stock ("productId");
CREATE INDEX IF NOT EXISTS ordivex_lots_product ON public.lots ("productId");
CREATE SCHEMA IF NOT EXISTS ordivex_private;
CREATE TABLE IF NOT EXISTS ordivex_private.stock_operations (
  id text PRIMARY KEY,
  digest bytea NOT NULL,
  receipt jsonb NOT NULL,
  committed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON ordivex_private.stock_operations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON ordivex_private.stock_operations TO authenticated;
ALTER TABLE ordivex_private.stock_operations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ordivex_receipt ON ordivex_private.stock_operations;
CREATE POLICY ordivex_receipt ON ordivex_private.stock_operations FOR ALL TO authenticated
  USING ((SELECT ordivex_private.terminal_allowed()))
  WITH CHECK ((SELECT ordivex_private.terminal_allowed()) AND current_setting('ordivex.stock_apply',true) = 'on');

-- Les droits et politiques des tables métier s'appliquent à l'appelant.
-- Une transaction PostgreSQL par pièce, y compris ses lots et ses mouvements.
CREATE OR REPLACE FUNCTION public.ordivex_stock_apply(p_op jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $stock$
DECLARE
  op_id text := p_op->>'id';
  fingerprint bytea := sha256(convert_to(p_op::text, 'UTF8'));
  prior ordivex_private.stock_operations%ROWTYPE;
  changes jsonb := p_op->'changes';
  change jsonb;
  item jsonb;
  base jsonb;
  old_row jsonb;
  receipt jsonb := '[]';
  relation_name text;
  fields text;
  affected integer;
  pid bigint;
  product_ids bigint[];
  head bigint;
  expected_head bigint;
  balance integer;
  expected integer;
  n integer;
  delta integer;
  revision bigint;
  previous public.movements%ROWTYPE;
  line public.stock%ROWTYPE;
  m jsonb;
  patches jsonb := '{}';
  current_lot public.lots%ROWTYPE;
  total bigint;
  lot_count bigint;
BEGIN
  IF NOT ordivex_private.terminal_allowed() THEN
    RAISE EXCEPTION 'Poste non autorisé' USING ERRCODE = '42501';
  END IF;
  IF op_id IS NULL OR op_id !~ '^[0-9a-f]{32}$' OR jsonb_typeof(changes) IS DISTINCT FROM 'array'
     OR jsonb_array_length(changes) = 0 THEN
    RAISE EXCEPTION 'Opération de stock invalide';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(op_id, 1977));
  SELECT * INTO prior FROM ordivex_private.stock_operations WHERE id = op_id;
  IF FOUND THEN
    IF prior.digest <> fingerprint THEN RAISE EXCEPTION 'Identifiant réutilisé avec un contenu différent'; END IF;
    RETURN prior.receipt;
  END IF;

  -- Même ordre pour tous les paniers, même lorsque les lignes arrivent en sens inverse.
  SELECT array_agg(DISTINCT product_id ORDER BY product_id) INTO product_ids
  FROM (
    SELECT CASE WHEN c->>'table' = 'products' THEN (c->'row'->>'id')::bigint
                ELSE (c->'row'->>'productId')::bigint END AS product_id
    FROM jsonb_array_elements(changes) c
  ) ids WHERE product_id IS NOT NULL;
  IF product_ids IS NULL THEN
    -- Un inventaire sans correction ne touche aucun article. Accepter
    -- uniquement la création de cette pièce, sans autre écriture ni solde.
    IF jsonb_array_length(changes) <> 1 OR changes->0->>'table' IS DISTINCT FROM 'inventories'
       OR changes->0->'base' IS DISTINCT FROM 'null'::jsonb
       OR coalesce(changes->0->'row'->>'status','') NOT IN ('validated_only','validated_adjusted')
       OR jsonb_typeof(changes->0->'row'->'items') IS DISTINCT FROM 'array'
       OR coalesce(p_op->'absolute','[]'::jsonb) <> '[]'::jsonb
    THEN RAISE EXCEPTION 'Produit absent'; END IF;
    product_ids := ARRAY[]::bigint[];
  END IF;
  -- Limité à la transaction courante. Une erreur annule aussi ce réglage.
  PERFORM set_config('ordivex.stock_apply', 'on', true);
  FOREACH pid IN ARRAY product_ids LOOP
    PERFORM pg_advisory_xact_lock(pid);
    SELECT * INTO line FROM public.stock WHERE "productId" = pid FOR UPDATE;
    IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = pid) AND
       (line.id IS NOT NULL OR EXISTS (SELECT 1 FROM public.lots WHERE "productId" = pid)) THEN
      RAISE EXCEPTION 'Stock sans fiche à rapprocher avant création (%)', pid;
    END IF;
    SELECT c INTO change FROM jsonb_array_elements(changes) c
      WHERE c->>'table' = 'stock' AND (c->'row'->>'productId')::bigint = pid;
    IF NOT FOUND THEN
      IF EXISTS (SELECT 1 FROM jsonb_array_elements(changes) c WHERE c->>'table' = 'movements'
                 AND (c->'row'->>'productId')::bigint = pid AND (c->'row'->>'quantity')::int <> 0)
      THEN RAISE EXCEPTION 'Mouvement sans stock'; END IF;
      CONTINUE;
    END IF;
    base := change->'base';
    item := change->'row';
    IF line.id IS DISTINCT FROM (CASE WHEN base = 'null'::jsonb THEN NULL::bigint ELSE (item->>'id')::bigint END)
        OR (line.id IS NOT NULL AND line.quantity IS NULL) THEN
      RAISE EXCEPTION 'Identité du stock modifiée (%)', pid;
    END IF;
    balance := coalesce(line.quantity, 0);
    expected := coalesce((base->>'quantity')::int, 0);
    head := line."lastMovementId";
    expected_head := (base->>'lastMovementId')::bigint;
    revision := coalesce(line."updatedAt", 0);
    IF (p_op->'absolute') @> to_jsonb(pid) AND (balance <> expected OR head IS DISTINCT FROM expected_head) THEN
      RAISE EXCEPTION 'Inventaire obsolète (%)', pid;
    END IF;
    -- Toute différence antérieure doit elle-même être justifiée jusqu'au solde connu.
    n := balance;
    WHILE head IS DISTINCT FROM expected_head LOOP
      SELECT * INTO previous FROM public.movements WHERE id = head AND "productId" = pid;
      IF NOT FOUND OR previous."stockAfter" IS DISTINCT FROM n OR previous."stockBefore" IS NULL
         OR previous."stockBefore" + previous.quantity IS DISTINCT FROM n
         OR previous."updatedAt" IS NULL OR previous."updatedAt" > revision THEN
        RAISE EXCEPTION 'Historique de stock incomplet (%)', pid;
      END IF;
      n := previous."stockBefore";
      head := previous."previousMovementId";
      revision := previous."updatedAt" - 1;
    END LOOP;
    IF n <> expected THEN RAISE EXCEPTION 'Solde antérieur injustifié (%)', pid; END IF;
    head := line."lastMovementId";
    revision := coalesce(line."updatedAt", 0);
    FOR m IN SELECT c->'row' FROM jsonb_array_elements(changes) c
        WHERE c->>'table' = 'movements' AND (c->'row'->>'productId')::bigint = pid LOOP
      delta := (m->>'quantity')::int;
      IF delta IS NULL OR (m->>'stockBefore')::int IS DISTINCT FROM expected
          OR (m->>'stockAfter')::int IS DISTINCT FROM expected + delta THEN
        RAISE EXCEPTION 'Variation de stock invalide (%)', pid;
      END IF;
      expected := expected + delta;
      IF balance + delta < 0 THEN RAISE EXCEPTION 'Stock insuffisant (%)', pid; END IF;
      revision := greatest(revision + 1, floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint);
      patches := patches || jsonb_build_object(m->>'id', jsonb_build_object(
        'stockBefore', balance, 'stockAfter', balance + delta, 'previousMovementId', head,
        'date', to_char(to_timestamp(revision / 1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'note', regexp_replace(m->>'note', 'Stock [0-9]+ → [0-9]+$', format('Stock %s → %s', balance, balance + delta)),
        'updatedAt', revision));
      balance := balance + delta;
      head := (m->>'id')::bigint;
    END LOOP;
    IF head IS NULL OR head IS DISTINCT FROM (item->>'lastMovementId')::bigint
       OR expected IS DISTINCT FROM (item->>'quantity')::int THEN
      RAISE EXCEPTION 'Mouvement final manquant (%)', pid;
    END IF;
    patches := patches || jsonb_build_object('s' || pid, jsonb_build_object(
      'quantity', balance, 'lastMovementId', head, 'updatedAt', revision, 'lastUpdated', revision));
  END LOOP;

  FOR change IN SELECT value FROM jsonb_array_elements(changes) LOOP
    relation_name := change->>'table';
    item := change->'row';
    base := change->'base';
    IF relation_name IS NULL OR relation_name NOT IN ('products','sales','saleItems','stock','lots',
        'movements','invoices','purchaseOrders','returns','cashRegister','auditLog','inventories','inventoryAdjustments')
        OR (item->>'id')::bigint IS NULL OR (item->>'updatedAt')::bigint IS NULL
        OR (relation_name IN ('lots','stock','movements','saleItems') AND item->>'productId' IS NULL)
        OR base IS NULL THEN RAISE EXCEPTION 'Ligne de stock invalide'; END IF;

    IF relation_name = 'stock' THEN
      item := item || (patches->('s' || (item->>'productId')));
      IF base <> 'null'::jsonb THEN
        item := jsonb_build_object('id', item->'id', 'productId', item->'productId') ||
                (patches->('s' || (item->>'productId')));
      END IF;
    ELSIF relation_name = 'movements' THEN
      IF base <> 'null'::jsonb THEN RAISE EXCEPTION 'Mouvement déjà enregistré'; END IF;
      item := item || coalesce(patches->(item->>'id'), '{}'::jsonb);
    ELSIF relation_name = 'lots' AND base <> 'null'::jsonb THEN
      SELECT * INTO current_lot FROM public.lots WHERE id = (item->>'id')::bigint FOR UPDATE;
      IF NOT FOUND OR current_lot."productId" IS DISTINCT FROM (item->>'productId')::bigint
        OR current_lot.status IS DISTINCT FROM base->>'status'
        OR coalesce(current_lot.location,'rayon') <> coalesce(base->>'location','rayon')
        OR current_lot."expiryDate" IS DISTINCT FROM base->>'expiryDate'
      THEN RAISE EXCEPTION 'Lot modifié ou indisponible'; END IF;
      n := current_lot.quantity + (item->>'quantity')::int - (base->>'quantity')::int;
      IF n < 0 OR n IS NULL THEN RAISE EXCEPTION 'Lot insuffisant'; END IF;
      IF current_lot.quantity <> (base->>'quantity')::int AND (
          item->>'status' IS DISTINCT FROM base->>'status' OR
          item->>'location' IS DISTINCT FROM base->>'location' OR
          item->>'expiryDate' IS DISTINCT FROM base->>'expiryDate') THEN
        RAISE EXCEPTION 'Modification de lot concurrente';
      END IF;
      revision := greatest(coalesce(current_lot."updatedAt",0) + 1, (item->>'updatedAt')::bigint);
      item := item || jsonb_build_object('quantity', n, 'updatedAt', revision);
    ELSIF base <> 'null'::jsonb THEN
      EXECUTE format('SELECT to_jsonb(t) FROM public.%I t WHERE id = $1 FOR UPDATE', relation_name)
        INTO old_row USING (item->>'id')::bigint;
      IF old_row IS NULL OR (old_row->>'updatedAt')::bigint IS DISTINCT FROM (base->>'version')::bigint THEN
        RAISE EXCEPTION 'Document absent ou modifié (%)', relation_name;
      END IF;
    END IF;

    -- Identifiants SQL issus exclusivement de la liste ci-dessus et du catalogue.
    -- Les colonnes absentes de la requête conservent leurs valeurs par défaut.
    SELECT string_agg(quote_ident(attname), ',' ORDER BY attnum) INTO fields
      FROM pg_attribute WHERE attrelid = format('public.%I', relation_name)::regclass
      AND attnum > 0 AND NOT attisdropped AND attgenerated = '' AND item ? attname::text;
    IF base = 'null'::jsonb THEN
      EXECUTE format('INSERT INTO public.%1$I (%2$s) SELECT %2$s FROM jsonb_populate_record(NULL::public.%1$I, $1)',
          relation_name, fields) USING item;
    ELSE
      EXECUTE format('UPDATE public.%1$I SET (%2$s) = (SELECT %2$s FROM jsonb_populate_record(NULL::public.%1$I, $1)) WHERE id = $2',
          relation_name, fields) USING item, (item->>'id')::bigint;
    END IF;
    GET DIAGNOSTICS affected = ROW_COUNT;
    IF affected <> 1 THEN RAISE EXCEPTION 'Écriture non confirmée (%)', relation_name; END IF;
    -- Ne pas dupliquer les données des patients dans les reçus.
    IF relation_name NOT IN ('stock','movements','lots') THEN
      item := jsonb_strip_nulls(jsonb_build_object('id',item->'id','productId',item->'productId','updatedAt',item->'updatedAt'));
    END IF;
    receipt := receipt || jsonb_build_array(item);
  END LOOP;

  FOREACH pid IN ARRAY product_ids LOOP
    IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = pid) THEN RAISE EXCEPTION 'Produit absent (%)', pid; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(changes) c WHERE c->>'table' IN ('lots','stock')
               AND (c->'row'->>'productId')::bigint = pid) THEN
      SELECT count(*), coalesce(sum(quantity) FILTER (WHERE status IN ('active','blocked','recalled')),0)
        INTO lot_count,total FROM public.lots WHERE "productId" = pid;
      SELECT quantity INTO balance FROM public.stock WHERE "productId" = pid;
      IF lot_count > 0 AND total IS DISTINCT FROM balance THEN RAISE EXCEPTION 'Écart stock et lots (%)', pid; END IF;
    END IF;
  END LOOP;
  receipt := jsonb_build_object('id',op_id,'rows',receipt);
  INSERT INTO ordivex_private.stock_operations(id,digest,receipt) VALUES (op_id,fingerprint,receipt);
  PERFORM set_config('ordivex.stock_apply', 'off', true);
  RETURN receipt;
END;
$stock$;

REVOKE ALL ON FUNCTION public.ordivex_stock_apply(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ordivex_stock_apply(jsonb) TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
