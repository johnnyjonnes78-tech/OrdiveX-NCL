-- OrdiveX — Annulation du contrôle de poste (registre d'appareils) côté serveur.
--
-- À exécuter UNIQUEMENT sur une pharmacie dont le diagnostic
-- (supabase_diagnostic_synchronisation_9_13_8.sql) a renvoyé controle_actif = true.
-- Objectif : revenir exactement au comportement d'avant l'activation — aucun
-- poste jamais bloqué, ni côté application (déjà fait le 20/12/2026 dans le
-- client), ni côté serveur. Ce script ne touche à aucune donnée métier, ne
-- supprime aucune colonne, ne retire que les politiques RESTRICTIVE ajoutées
-- par activation_acces_9_13_8.sql / migration_stock_9_13_8.sql /
-- migration_connexion_employes_9_13_9.sql. Les politiques permissives
-- d'origine (ex: "products_policy_select") restent intactes et reprennent
-- seules la main, exactement comme avant toute cette migration.
--
-- Les tables "inventories" et "inventoryAdjustments" sont volontairement
-- exclues : sur une pharmacie où ces tables ont été créées PAR l'activation,
-- leurs seules politiques permissives sont celles ajoutées par cette même
-- activation (ordivex_inventory_read/create) — les retirer rendrait ces deux
-- tables totalement inaccessibles. Si besoin, les traiter séparément après
-- vérification manuelle de leurs politiques existantes.
BEGIN;
SET LOCAL lock_timeout = '2s';

DO $revert$
DECLARE
  name text;
  names constant text[] := ARRAY[
    'products','stock','lots','movements','app_users','auditLog','sales','saleItems',
    'suppliers','purchaseOrders','invoices','patients','prescriptions','returns',
    'settings','alerts','cashRegister','shifts','insurances','insurancePayments',
    'prep_transfers','stockValueSnapshots','pull_tracking','push_tracking',
    'employees','hr_advances','hr_attendance','hr_leaves','hr_payroll'
  ];
BEGIN
  FOREACH name IN ARRAY names LOOP
    IF to_regclass(format('public.%I', name)) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('DROP POLICY IF EXISTS ordivex_terminal ON public.%I', name);
    EXECUTE format('DROP POLICY IF EXISTS ordivex_no_anon ON public.%I', name);
  END LOOP;

  -- Politiques spécifiques au stock (migration_stock_9_13_8.sql)
  FOREACH name IN ARRAY ARRAY['products','stock','lots','movements'] LOOP
    IF to_regclass(format('public.%I', name)) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('DROP POLICY IF EXISTS ordivex_stock_insert ON public.%I', name);
    EXECUTE format('DROP POLICY IF EXISTS ordivex_stock_update ON public.%I', name);
  END LOOP;

  -- Politiques employé (migration_connexion_employes_9_13_9.sql)
  IF to_regclass('public.app_users') IS NOT NULL THEN
    DROP POLICY IF EXISTS ordivex_employee_read ON public.app_users;
    DROP POLICY IF EXISTS ordivex_employee_insert ON public.app_users;
    DROP POLICY IF EXISTS ordivex_employee_update ON public.app_users;
    DROP POLICY IF EXISTS ordivex_employee_delete ON public.app_users;
  END IF;
  IF to_regclass('public.settings') IS NOT NULL THEN
    DROP POLICY IF EXISTS ordivex_employee_settings ON public.settings;
  END IF;
END;
$revert$;

NOTIFY pgrst, 'reload schema';

-- Vérification : doit renvoyer controle_actif = false désormais (NULL si la
-- fonction de diagnostic elle-même n'existe pas sur ce projet).
SELECT CASE WHEN to_regprocedure('public.ordivex_terminal_status()') IS NOT NULL
  THEN (public.ordivex_terminal_status()->>'enforced')::boolean END AS controle_actif_apres;

COMMIT;
