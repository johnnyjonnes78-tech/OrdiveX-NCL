-- OrdiveX 9.13.9 — Mise à jour des pharmacies existantes depuis la version 9.13.8 ou antérieure
-- Faire une sauvegarde et la vérifier avant toute intervention.
-- Premier passage en mode preparation. Les postes gardent leurs droits actuels.
-- Vérifier que les comptes employés sont actifs et synchronisés sur ce projet.
-- Pour la bascule, arrêter les écritures, vérifier les files et la version de TOUTES
-- les caisses. Remplacer 'preparation' par 'activation' uniquement dans le SET ci-dessous.
-- Pour la connexion automatique, utiliser OrdiveX 9.13.9 sur chaque poste.
-- Généré avec node tests/prepare-supabase.cjs --write
-- Vérifier le projet sélectionné. Exécuter le fichier entier dans le SQL Editor.
BEGIN;
SET LOCAL search_path = public, pg_temp;
SET LOCAL lock_timeout = '2s';
SET LOCAL ordivex.mode_9138 = 'preparation';
DO $verification$
BEGIN
  IF current_setting('ordivex.mode_9138') NOT IN ('preparation','activation') THEN
    RAISE EXCEPTION 'Mode de mise à jour inconnu';
  END IF;
  IF to_regclass('public.products') IS NULL OR to_regclass('public.stock') IS NULL
    OR to_regclass('public.lots') IS NULL OR to_regclass('public.movements') IS NULL THEN
    RAISE EXCEPTION 'Schéma de pharmacie incomplet. Vérifier la cible et les tables avant de continuer.';
  END IF;
END;
$verification$;

-- PARTIE 3/3 — Registre des postes et gestion du stock 9.13.8
-- migration_acces_9_13_8.sql
DO $prepare_registry$
BEGIN
  IF to_regprocedure('public.ordivex_employee_login(text,text,text)') IS NULL THEN
    EXECUTE $registry_9138$
SET LOCAL lock_timeout = '2s';
CREATE SCHEMA IF NOT EXISTS ordivex_private;
REVOKE ALL ON SCHEMA ordivex_private FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA ordivex_private TO authenticated;
CREATE TABLE IF NOT EXISTS ordivex_private.terminals (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  label text NOT NULL CHECK (btrim(label) <> ''),
  enabled boolean NOT NULL DEFAULT true,
  registered_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON ordivex_private.terminals FROM PUBLIC, anon, authenticated;
GRANT SELECT (user_id, enabled) ON ordivex_private.terminals TO authenticated;
ALTER TABLE ordivex_private.terminals ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ordivex_self ON ordivex_private.terminals;
CREATE POLICY ordivex_self ON ordivex_private.terminals FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) AND enabled);

CREATE OR REPLACE FUNCTION ordivex_private.terminal_allowed()
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $allowed$
  SELECT EXISTS (SELECT 1 FROM ordivex_private.terminals
    WHERE user_id = (SELECT auth.uid()) AND enabled);
$allowed$;
REVOKE ALL ON FUNCTION ordivex_private.terminal_allowed() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION ordivex_private.terminal_allowed() TO authenticated;

-- Le diagnostic ne révèle que l'identité de la session en cours.
CREATE OR REPLACE FUNCTION public.ordivex_terminal_status()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $status$
  SELECT pg_catalog.jsonb_build_object(
    'uid', auth.uid(), 'allowed', ordivex_private.terminal_allowed(),
    'enforced', EXISTS (SELECT 1 FROM pg_catalog.pg_policy
      WHERE polrelid = 'public.products'::regclass AND polname = 'ordivex_terminal' AND NOT polpermissive)
  );
$status$;
REVOKE ALL ON FUNCTION public.ordivex_terminal_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ordivex_terminal_status() TO authenticated;
$registry_9138$;
  END IF;
END;
$prepare_registry$;

-- L’éditeur Supabase ne prend pas en charge les inclusions de fichiers psql.
-- Les trois blocs suivants activent les droits, le stock et les comptes.
-- Aucune donnée saisie par un poste n’est interpolée.
DO $mise_a_jour$
BEGIN
  IF current_setting('ordivex.mode_9138') = 'preparation' THEN
    RETURN;
  END IF;
  IF current_setting('ordivex.mode_9138') NOT IN ('activation','installation') THEN
    RAISE EXCEPTION 'Mode de déploiement inconnu';
  END IF;
  -- activation_acces_9_13_8.sql
  EXECUTE $droits_9138$
SET LOCAL lock_timeout = '2s';
DO $access$
DECLARE
  allowed_names constant text[] := ARRAY[
    'products','stock','lots','movements','app_users','auditLog','sales','saleItems',
    'suppliers','purchaseOrders','invoices','patients','prescriptions','returns',
    'settings','alerts','cashRegister','inventories','inventoryAdjustments','shifts',
    'insurances','insurancePayments','prep_transfers','stockValueSnapshots',
    'pull_tracking','push_tracking','employees','hr_advances','hr_attendance','hr_leaves','hr_payroll'
  ];
  name text;
BEGIN
  IF current_setting('ordivex.mode_9138') <> 'installation'
    AND NOT EXISTS (SELECT 1 FROM ordivex_private.terminals WHERE enabled)
    AND NOT EXISTS (
      SELECT FROM public.app_users a WHERE active IS TRUE AND role='admin'
        AND btrim(username)<>'' AND btrim(password::text)<>''
        AND NOT EXISTS (SELECT FROM public.app_users b WHERE b.id<>a.id
          AND lower(btrim(b.username))=lower(btrim(a.username)))
    )
    THEN RAISE EXCEPTION 'Aucun poste autorisé ni administrateur actif unique. Activation annulée.'; END IF;
  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','f')
      AND (NOT c.relname = ANY(allowed_names) OR c.relkind NOT IN ('r','p'))
      AND (has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
        OR has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'))
  ) THEN RAISE EXCEPTION 'Table ou vue exposée hors périmètre. Vérification nécessaire.'; END IF;
  -- Des installations anciennes n'ont pas encore les deux tables. Les créer
  -- sous le verrou de cette activation et leur appliquer les mêmes restrictions.
  IF to_regclass('public.inventories') IS NULL THEN
    CREATE TABLE public.inventories (
      id bigint PRIMARY KEY, date text, "userId" bigint, status text, notes text,
      "updatedAt" bigint, "createdAt" bigint
    );
    GRANT SELECT, INSERT ON public.inventories TO authenticated;
  END IF;
  IF to_regclass('public."inventoryAdjustments"') IS NULL THEN
    CREATE TABLE public."inventoryAdjustments" (
      id bigint PRIMARY KEY, "inventoryId" bigint, "productId" bigint, "lotId" bigint,
      "expectedQty" integer, "countedQty" integer, difference integer, date text,
      "userId" bigint, notes text, "updatedAt" bigint, "createdAt" bigint
    );
    GRANT SELECT, INSERT ON public."inventoryAdjustments" TO authenticated;
  END IF;
  FOREACH name IN ARRAY allowed_names LOOP
    IF to_regclass(format('public.%I',name)) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', name);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon', name);
    EXECUTE format('REVOKE TRUNCATE, REFERENCES, TRIGGER ON public.%I FROM authenticated', name);
    EXECUTE format('DROP POLICY IF EXISTS ordivex_terminal ON public.%I', name);
    EXECUTE format('DROP POLICY IF EXISTS ordivex_no_anon ON public.%I', name);
    EXECUTE format('CREATE POLICY ordivex_no_anon ON public.%I AS RESTRICTIVE FOR ALL TO anon
      USING (false) WITH CHECK (false)', name);
    EXECUTE format('CREATE POLICY ordivex_terminal ON public.%I AS RESTRICTIVE FOR ALL TO authenticated
      USING ((SELECT ordivex_private.terminal_allowed())) WITH CHECK ((SELECT ordivex_private.terminal_allowed()))', name);
    -- Le schéma historique ne donnait aucun droit explicite sur ces quatre
    -- tables. Compléter uniquement les installations sans droit métier, une
    -- fois le filtre de poste installé. Préserver les droits partiels choisis.
    IF name IN ('invoices','shifts','insurances','insurancePayments')
       AND NOT has_any_column_privilege('authenticated',format('public.%I',name),'SELECT,INSERT,UPDATE')
       AND NOT has_table_privilege('authenticated',format('public.%I',name),'DELETE') THEN
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON public.%I TO authenticated', name);
    END IF;
    IF has_table_privilege('anon', format('public.%I',name), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
       OR has_table_privilege('authenticated',format('public.%I',name),'TRUNCATE')
       OR NOT has_table_privilege('authenticated',format('public.%I',name),'SELECT') THEN
      RAISE EXCEPTION 'Droits incompatibles sur %',name;
    END IF;
  END LOOP;
END;
$access$;
$droits_9138$;
  -- migration_stock_9_13_8.sql
  EXECUTE $stock_9138$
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
$stock_9138$;
  EXECUTE $employees_9139$
SET LOCAL lock_timeout = '2s';
DO $check_employee$
BEGIN
  IF to_regprocedure('public.ordivex_stock_apply(jsonb)') IS NULL
     OR to_regclass('ordivex_private.terminals') IS NULL THEN
    RAISE EXCEPTION 'Activer le stock 9.13.8 avant la connexion des employés';
  END IF;
  IF EXISTS (
    SELECT FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p')
    AND (c.relname IN ('app_users','settings','products','stock','lots','movements')
         OR has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE'))
    AND (NOT c.relrowsecurity OR NOT EXISTS (
      SELECT FROM pg_policy p WHERE p.polrelid=c.oid AND NOT p.polpermissive
        AND p.polname='ordivex_terminal' AND p.polcmd='*' AND 'authenticated'::regrole=ANY(p.polroles)))
  ) THEN RAISE EXCEPTION 'Contrôle des postes incomplet. Connexion des employés suspendue.'; END IF;
END;
$check_employee$;

CREATE TABLE IF NOT EXISTS ordivex_private.employee_sessions (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  account_id bigint NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  login_id uuid NOT NULL DEFAULT gen_random_uuid(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS ordivex_employee_accounts ON ordivex_private.employee_sessions(account_id);
CREATE TABLE IF NOT EXISTS ordivex_private.login_limits (
  bucket text PRIMARY KEY,
  since timestamptz NOT NULL,
  attempts integer NOT NULL
);
ALTER TABLE ordivex_private.employee_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ordivex_private.login_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ordivex_private.employee_sessions,ordivex_private.login_limits FROM PUBLIC,anon,authenticated;

-- Les fonctions privées vérifient exclusivement la session Supabase appelante.
-- Aucun appelant ne fournit l'UUID à autoriser. Un poste révoqué reste refusé.
CREATE OR REPLACE FUNCTION ordivex_private.employee_context()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $ctx$
  SELECT jsonb_build_object('id',a.id,'role',a.role)
  FROM ordivex_private.employee_sessions s JOIN public.app_users a ON a.id=s.account_id
  WHERE s.user_id=(SELECT auth.uid()) AND s.expires_at>statement_timestamp()
    AND a.active IS TRUE AND NOT EXISTS (
      SELECT FROM ordivex_private.terminals t WHERE t.user_id=s.user_id);
$ctx$;
REVOKE ALL ON FUNCTION ordivex_private.employee_context() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ordivex_private.employee_context() TO authenticated;

CREATE OR REPLACE FUNCTION ordivex_private.terminal_allowed()
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $allowed$
  SELECT EXISTS (SELECT FROM ordivex_private.terminals WHERE user_id=(SELECT auth.uid()) AND enabled)
    OR (SELECT ordivex_private.employee_context()) IS NOT NULL;
$allowed$;

CREATE OR REPLACE FUNCTION public.ordivex_terminal_status()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $status$
  SELECT jsonb_build_object(
    'uid',auth.uid(),'allowed',ordivex_private.terminal_allowed(),
    'enforced',EXISTS(SELECT FROM pg_catalog.pg_policy WHERE polrelid='public.products'::regclass
      AND polname='ordivex_terminal' AND NOT polpermissive),
    'employeeLogin',true,
    'registered',EXISTS(SELECT FROM ordivex_private.terminals WHERE user_id=(SELECT auth.uid()) AND enabled),
    'employeeId',ordivex_private.employee_context()->'id');
$status$;
REVOKE ALL ON FUNCTION public.ordivex_terminal_status() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ordivex_terminal_status() TO authenticated;

-- Un employé ordinaire ne peut ni télécharger les autres comptes ni se
-- promouvoir administrateur. Conserver les filtres métier déjà en place.
CREATE OR REPLACE FUNCTION ordivex_private.account_admin()
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $manager$
  SELECT EXISTS(SELECT FROM ordivex_private.terminals WHERE user_id=(SELECT auth.uid()) AND enabled)
    OR coalesce((SELECT ordivex_private.employee_context())->>'role'='admin',false);
$manager$;
REVOKE ALL ON FUNCTION ordivex_private.account_admin() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ordivex_private.account_admin() TO authenticated;
DROP POLICY IF EXISTS ordivex_employee_read ON public.app_users;
CREATE POLICY ordivex_employee_read ON public.app_users AS RESTRICTIVE FOR SELECT TO authenticated
  USING ((SELECT ordivex_private.account_admin()) OR id=((SELECT ordivex_private.employee_context())->>'id')::bigint);
DROP POLICY IF EXISTS ordivex_employee_insert ON public.app_users;
CREATE POLICY ordivex_employee_insert ON public.app_users AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK ((SELECT ordivex_private.account_admin()));
DROP POLICY IF EXISTS ordivex_employee_update ON public.app_users;
CREATE POLICY ordivex_employee_update ON public.app_users AS RESTRICTIVE FOR UPDATE TO authenticated
  USING ((SELECT ordivex_private.account_admin())) WITH CHECK ((SELECT ordivex_private.account_admin()));
DROP POLICY IF EXISTS ordivex_employee_delete ON public.app_users;
CREATE POLICY ordivex_employee_delete ON public.app_users AS RESTRICTIVE FOR DELETE TO authenticated
  USING ((SELECT ordivex_private.account_admin()));

-- Ne pas divulguer les codes des collègues lors de la synchronisation.
DROP POLICY IF EXISTS ordivex_employee_settings ON public.settings;
CREATE POLICY ordivex_employee_settings ON public.settings AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT ordivex_private.account_admin()) OR
    (NOT starts_with(key,'pin_user_') AND NOT starts_with(key,'user_permissions_')) OR
    key IN ('pin_user_'||((SELECT ordivex_private.employee_context())->>'id'),
            'user_permissions_'||((SELECT ordivex_private.employee_context())->>'id')))
  WITH CHECK ((SELECT ordivex_private.account_admin()) OR
    (NOT starts_with(key,'pin_user_') AND NOT starts_with(key,'user_permissions_')) OR
    key='pin_user_'||((SELECT ordivex_private.employee_context())->>'id'));

CREATE OR REPLACE FUNCTION ordivex_private.end_employee_sessions()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $revoke$
BEGIN
  DELETE FROM ordivex_private.employee_sessions WHERE account_id=OLD.id;
  RETURN NEW;
END;
$revoke$;
REVOKE ALL ON FUNCTION ordivex_private.end_employee_sessions() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS ordivex_employee_changed ON public.app_users;
CREATE TRIGGER ordivex_employee_changed AFTER UPDATE OF active,username,password,role ON public.app_users
  FOR EACH ROW WHEN (OLD.active IS DISTINCT FROM NEW.active OR OLD.username IS DISTINCT FROM NEW.username
    OR OLD.password IS DISTINCT FROM NEW.password OR OLD.role IS DISTINCT FROM NEW.role)
  EXECUTE FUNCTION ordivex_private.end_employee_sessions();

-- Les refus sont retournés sans exception pour conserver les compteurs.
-- Un seul compteur par session et par compte réel, y compris en cas de concurrence.
CREATE OR REPLACE FUNCTION ordivex_private.login_attempt(k text, max_attempts integer)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $limit$
DECLARE n integer;
BEGIN
  INSERT INTO ordivex_private.login_limits AS l(bucket,since,attempts)
    VALUES (k,statement_timestamp(),1) ON CONFLICT(bucket) DO UPDATE SET
    attempts=CASE WHEN l.since<=statement_timestamp()-interval '5 minutes' THEN 1 ELSE least(l.attempts+1,max_attempts+1) END,
    since=CASE WHEN l.since<=statement_timestamp()-interval '5 minutes' THEN statement_timestamp() ELSE l.since END
    RETURNING attempts INTO n;
  RETURN n<=max_attempts;
END;
$limit$;
REVOKE ALL ON FUNCTION ordivex_private.login_attempt(text,integer) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION ordivex_private.login_employee(p_username text,p_password text,p_pin text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $login$
DECLARE
  caller uuid:=auth.uid();
  account public.app_users%ROWTYPE;
  required_pin text;
  principal text:=lower(btrim(p_username));
  account_bucket text;
  ticket uuid;
  denied constant jsonb:='{"status":"denied"}'::jsonb;
  limited constant jsonb:='{"status":"limited"}'::jsonb;
BEGIN
  IF caller IS NULL OR coalesce(principal,'')='' OR coalesce(btrim(p_password),'')=''
    OR length(principal)>256 OR length(p_password)>1024 OR length(p_pin)>64
    OR EXISTS(SELECT FROM ordivex_private.terminals WHERE user_id=caller)
    THEN RETURN denied; END IF;
  IF NOT ordivex_private.login_attempt('s:'||caller,20) THEN RETURN limited; END IF;
  BEGIN
    SELECT * INTO STRICT account FROM public.app_users WHERE lower(btrim(username))=principal FOR SHARE;
  EXCEPTION WHEN no_data_found OR too_many_rows THEN RETURN denied;
  END;
  account_bucket:='a:'||account.id;
  IF NOT ordivex_private.login_attempt(account_bucket,12) THEN RETURN limited; END IF;
  IF account.active IS NOT TRUE OR coalesce(btrim(account.role),'')=''
     OR btrim(account.password::text) IS DISTINCT FROM btrim(p_password) THEN RETURN denied; END IF;
  SELECT s.value::text INTO required_pin FROM public.settings s WHERE s.key='pin_user_'||account.id;
  IF coalesce(required_pin,'') NOT IN ('','0000') THEN
    IF coalesce(p_pin,'')='' THEN RETURN '{"status":"pin_required"}'::jsonb; END IF;
    IF p_pin IS DISTINCT FROM required_pin THEN RETURN denied; END IF;
  END IF;
  DELETE FROM ordivex_private.login_limits WHERE bucket IN ('s:'||caller,account_bucket);
  INSERT INTO ordivex_private.employee_sessions(user_id,account_id,expires_at)
    VALUES(caller,account.id,statement_timestamp()+interval '24 hours')
    ON CONFLICT(user_id) DO UPDATE SET account_id=excluded.account_id,
      expires_at=excluded.expires_at,login_id=gen_random_uuid()
    RETURNING login_id INTO ticket;
  RETURN jsonb_build_object('status','ok','loginId',ticket,'pinVerified',coalesce(required_pin,'') NOT IN ('','0000'),
    'permissions',(SELECT value FROM public.settings WHERE key='user_permissions_'||account.id),
    'account',jsonb_build_object('id',account.id,'username',account.username,'role',account.role,
      'active',true,'name',account.name,'updatedAt',account."updatedAt"));
END;
$login$;
REVOKE ALL ON FUNCTION ordivex_private.login_employee(text,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ordivex_private.login_employee(text,text,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.ordivex_employee_login(p_username text,p_password text,p_pin text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path='' AS $entry$
  SELECT ordivex_private.login_employee(p_username,p_password,p_pin);
$entry$;
REVOKE ALL ON FUNCTION public.ordivex_employee_login(text,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ordivex_employee_login(text,text,text) TO authenticated;

CREATE OR REPLACE FUNCTION ordivex_private.logout_employee(p_login_id uuid)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path='' AS $leave$
  WITH revoked AS (DELETE FROM ordivex_private.employee_sessions
    WHERE user_id=(SELECT auth.uid()) AND login_id=p_login_id RETURNING 1)
  SELECT EXISTS(SELECT FROM revoked);
$leave$;
REVOKE ALL ON FUNCTION ordivex_private.logout_employee(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ordivex_private.logout_employee(uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.ordivex_employee_logout(p_login_id uuid)
RETURNS boolean LANGUAGE sql SECURITY INVOKER SET search_path='' AS $exit$
  SELECT ordivex_private.logout_employee(p_login_id);
$exit$;
REVOKE ALL ON FUNCTION public.ordivex_employee_logout(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ordivex_employee_logout(uuid) TO authenticated;
NOTIFY pgrst, 'reload schema';
SELECT true AS connexion_employes_installee, count(*) FILTER(WHERE active IS TRUE) AS comptes_actifs
FROM public.app_users;
$employees_9139$;
END;
$mise_a_jour$;

NOTIFY pgrst, 'reload schema';
SELECT current_setting('ordivex.mode_9138') AS mode,
  (SELECT count(*) FROM ordivex_private.terminals WHERE enabled) AS postes_enregistres,
  (public.ordivex_terminal_status()->>'enforced')::boolean AS controle_actif,
  to_regprocedure('public.ordivex_stock_apply(jsonb)') IS NOT NULL AS fonction_stock_presente,
  to_regprocedure('public.ordivex_employee_login(text,text,text)') IS NOT NULL AS connexion_employes;
COMMIT;
