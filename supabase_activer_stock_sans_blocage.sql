-- OrdiveX — Activer la synchronisation du stock SANS verrouillage de poste.
--
-- POUR QUI : toute pharmacie dont le diagnostic renvoie
--   fonction_stock_presente = false
-- Sur ces pharmacies, l'application ne peut PAS envoyer le stock au cloud :
-- chaque vente ou entrée de stock crée une opération qui reste bloquée en
-- file locale, car le client appelle toujours la fonction ordivex_stock_apply.
-- Rien n'est perdu, mais rien ne part tant que cette fonction n'existe pas.
--
-- CE QUE FAIT CE SCRIPT
--   1. Ajoute les colonnes de stock manquantes (chaîne des mouvements, lots,
--      ventilation des lots sur les ventes, inventaires).
--   2. Installe la fonction ordivex_stock_apply, qui écrit le stock de façon
--      atomique et vérifie soldes, lots et historique à chaque envoi.
--   3. N'installe AUCUN contrôle de poste : conformément à la décision du
--      20/12/2026, aucun appareil ne doit jamais être refusé. terminal_allowed()
--      renvoie toujours true et aucune règle RESTRICTIVE n'est posée.
--
-- CE QU'IL NE FAIT PAS : il ne touche à aucune quantité, ne supprime aucune
-- ligne, ne modifie aucune donnée métier. Réexécutable sans danger.
--
-- Si le diagnostic renvoie plutôt controle_actif = true, utiliser d'abord
-- supabase_desactiver_controle_poste.sql : cette pharmacie a déjà la fonction.
BEGIN;
SET LOCAL lock_timeout = '3s';

-- Garde-fou : un index unique sur stock("productId") est indispensable à la
-- fonction (sans lui elle lirait silencieusement l'une des deux lignes au
-- hasard). Il échouerait sur une pharmacie ayant deux soldes pour un même
-- produit, en laissant un message technique. On s'arrête ici avec une
-- consigne exploitable, sans rien avoir modifié.
--
-- L'écran « Corriger les écarts » ne traite PAS ce cas : il signale les
-- doublons mais les classe en vérification manuelle, car choisir la bonne
-- ligne est une décision métier (les deux quantités ne s'additionnent jamais).
DO $doublons$
DECLARE n bigint;
BEGIN
  SELECT count(*) INTO n FROM (
    SELECT "productId" FROM public.stock WHERE "productId" IS NOT NULL
    GROUP BY "productId" HAVING count(*) > 1
  ) d;
  IF n > 0 THEN
    RAISE EXCEPTION 'ARRET : % produit(s) ont plusieurs lignes de stock. Exécutez diagnostic_doublons_stock.sql (lecture seule) pour voir lesquels et comment les traiter, puis relancez ce script. Aucune modification effectuée.', n;
  END IF;
END;
$doublons$;

CREATE SCHEMA IF NOT EXISTS ordivex_private;
REVOKE ALL ON SCHEMA ordivex_private FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA ordivex_private TO authenticated;

-- Point de contrôle neutralisé d'emblée : la fonction de stock l'interroge
-- avant d'écrire. Le laisser à false referait apparaître « Poste non autorisé ».
CREATE OR REPLACE FUNCTION ordivex_private.terminal_allowed()
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $allowed$ SELECT true $allowed$;
REVOKE ALL ON FUNCTION ordivex_private.terminal_allowed() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION ordivex_private.terminal_allowed() TO authenticated;

-- Diagnostic du poste, utilisé par l'écran Paramètres et par les scripts de
-- contrôle. « enforced » reste false tant qu'aucune règle RESTRICTIVE n'existe.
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

-- ── Colonnes de stock (identiques à migration_stock_9_13_8.sql) ──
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

-- ── Tables d'inventaire, créées si l'ancienne pharmacie ne les a pas ──
-- Accès ouvert comme le reste du schéma historique (règle permissive),
-- sans filtre par poste.
CREATE TABLE IF NOT EXISTS public.inventories (
  id bigint PRIMARY KEY, date text, "userId" bigint, status text, notes text,
  "updatedAt" bigint, "createdAt" bigint
);
CREATE TABLE IF NOT EXISTS public."inventoryAdjustments" (
  id bigint PRIMARY KEY, "inventoryId" bigint, "productId" bigint, "lotId" bigint,
  "expectedQty" integer, "countedQty" integer, difference integer, date text,
  "userId" bigint, notes text, "updatedAt" bigint, "createdAt" bigint
);
DO $inventaires$
DECLARE cible text;
BEGIN
  FOREACH cible IN ARRAY ARRAY['inventories','inventoryAdjustments'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', cible);
    -- N'ajouter une règle permissive que si la table n'en a aucune : sur une
    -- pharmacie déjà configurée, ses propres règles restent en vigueur.
    IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = format('public.%I', cible)::regclass AND polpermissive) THEN
      EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL USING (true) WITH CHECK (true)', cible || '_policy_all', cible);
    END IF;
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO authenticated', cible);
  END LOOP;
END;
$inventaires$;

CREATE UNIQUE INDEX IF NOT EXISTS ordivex_stock_product ON public.stock ("productId");
CREATE INDEX IF NOT EXISTS ordivex_lots_product ON public.lots ("productId");

-- Registre des reçus d'opérations : garantit qu'un même envoi rejoué ne soit
-- jamais appliqué deux fois (reprise après coupure réseau).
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
  USING (true) WITH CHECK (true);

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

-- Vérification finale. Attendu : fonction_stock_presente = true (le stock peut
-- enfin partir vers le cloud) et controle_actif = false (aucun poste bloqué).
SELECT
  to_regprocedure('public.ordivex_stock_apply(jsonb)') IS NOT NULL AS fonction_stock_presente,
  CASE WHEN to_regprocedure('public.ordivex_terminal_status()') IS NOT NULL
    THEN (public.ordivex_terminal_status()->>'enforced')::boolean END AS controle_actif,
  NOT ordivex_private.terminal_allowed() AS blocage_rpc_stock;

COMMIT;
