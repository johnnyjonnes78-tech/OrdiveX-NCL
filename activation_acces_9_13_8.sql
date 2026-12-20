-- Étape 2. Restreint les accès de toute la pharmacie de test.
-- À exécuter après enregistrement et vérification de TOUS les postes attendus.
BEGIN;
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
  IF NOT EXISTS (SELECT 1 FROM ordivex_private.terminals WHERE enabled)
    THEN RAISE EXCEPTION 'Aucun poste autorisé. Activation annulée.'; END IF;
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
COMMIT;
