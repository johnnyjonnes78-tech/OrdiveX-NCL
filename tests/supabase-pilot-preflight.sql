-- Projet de la pharmacie à vérifier, depuis une session SQL d'administration.
-- Lecture seule avant et après les migrations. Un résultat favorable sur les
-- droits ne valide pas les stocks, les comptes des postes ou les sauvegardes.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='15s';
WITH expected(name) AS (
  VALUES ('products'),('stock'),('movements'),('lots'),('sales'),('saleItems'),
    ('inventories'),('inventoryAdjustments'),('app_users'),('settings'),
    ('invoices'),('purchaseOrders'),('returns'),('cashRegister'),('auditLog')
), targets AS (
  SELECT c.oid,c.relname,c.relkind,c.relrowsecurity,
    has_table_privilege('anon',c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') AS anon_access,
    has_table_privilege('authenticated',c.oid,'TRUNCATE') AS can_truncate,
    EXISTS (SELECT FROM pg_policy p WHERE p.polrelid=c.oid AND NOT p.polpermissive
      AND p.polname='ordivex_terminal' AND p.polcmd='*'
      AND 'authenticated'::regrole=ANY(p.polroles)) AS restricted
  FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p','v','m','f')
), missing AS (
  SELECT e.name FROM expected e LEFT JOIN targets t ON t.relname=e.name AND t.relkind IN ('r','p')
  WHERE t.oid IS NULL
), required_columns(t,k) AS (
  VALUES ('stock','lastMovementId'),('movements','stockBefore'),('movements','stockAfter'),
    ('movements','previousMovementId'),('saleItems','lotAllocations'),('saleItems','stockUnitFactor'),
    ('inventories','items'),('inventories','productsCount'),('inventories','gapsCount'),
    ('inventoryAdjustments','inventoryId'),('inventoryAdjustments','oldQty'),
    ('inventoryAdjustments','newQty'),('inventoryAdjustments','gap')
), absent AS (
  SELECT r.t||'.'||r.k AS field FROM required_columns r WHERE NOT EXISTS (
    SELECT FROM targets t JOIN pg_attribute a ON a.attrelid=t.oid
      WHERE t.relname=r.t AND a.attname=r.k AND a.attnum>0 AND NOT a.attisdropped)
), functions AS (
  SELECT to_regprocedure('public.ordivex_terminal_status()') AS registry,
         to_regprocedure('public.ordivex_stock_apply(jsonb)') AS apply_stock
)
SELECT jsonb_build_object(
  'tables_absentes', coalesce((SELECT jsonb_agg(name ORDER BY name) FROM missing),'[]'::jsonb),
  'colonnes_absentes',coalesce((SELECT jsonb_agg(field ORDER BY field) FROM absent),'[]'::jsonb),
  'tables_ou_vues_anonymes',(SELECT count(*) FROM targets WHERE anon_access),
  'tables_truncate',(SELECT count(*) FROM targets WHERE can_truncate),
  'tables_sans_filtre_poste',(SELECT count(*) FROM targets WHERE relkind IN ('r','p') AND (NOT restricted OR NOT relrowsecurity)),
  'registre_present',registry IS NOT NULL AND to_regclass('ordivex_private.terminals') IS NOT NULL,
  'fonction_stock_presente',apply_stock IS NOT NULL,
  'fonction_stock_invoquable',coalesce(has_function_privilege('authenticated',apply_stock,'EXECUTE')
    AND NOT has_function_privilege('anon',apply_stock,'EXECUTE')
    AND EXISTS (SELECT FROM pg_proc WHERE oid=apply_stock AND NOT prosecdef),false)
) AS controle FROM functions;
COMMIT;
