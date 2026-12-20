-- Comparer les mêmes tables, au même point de sauvegarde, avant toute migration.
-- Exécuter avec un rôle d’administration. Une table absente ou filtrée invalide le relevé.
-- Le résultat est agrégé et ne contient ni ligne métier ni identifiant individuel.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '45s';
SET LOCAL timezone = 'UTC';
SET LOCAL datestyle = 'ISO, YMD';
SET LOCAL extra_float_digits = 3;
SET LOCAL search_path = pg_catalog;
WITH tables_attendues(nom) AS (
  VALUES ('products'),('stock'),('lots'),('movements'),('sales'),('saleItems'),('returns'),('purchaseOrders'),('invoices'),('inventories'),('inventoryAdjustments')
), lignes(nom, contenu) AS (
  SELECT 'products', to_jsonb(t) FROM public."products" t
  UNION ALL
  SELECT 'stock', to_jsonb(t) FROM public."stock" t
  UNION ALL
  SELECT 'lots', to_jsonb(t) FROM public."lots" t
  UNION ALL
  SELECT 'movements', to_jsonb(t) FROM public."movements" t
  UNION ALL
  SELECT 'sales', to_jsonb(t) FROM public."sales" t
  UNION ALL
  SELECT 'saleItems', to_jsonb(t) FROM public."saleItems" t
  UNION ALL
  SELECT 'returns', to_jsonb(t) FROM public."returns" t
  UNION ALL
  SELECT 'purchaseOrders', to_jsonb(t) FROM public."purchaseOrders" t
  UNION ALL
  SELECT 'invoices', to_jsonb(t) FROM public."invoices" t
  UNION ALL
  SELECT 'inventories', to_jsonb(t) FROM public."inventories" t
  UNION ALL
  SELECT 'inventoryAdjustments', to_jsonb(t) FROM public."inventoryAdjustments" t
), empreintes AS (
  SELECT nom, sha256(convert_to(contenu::text, 'UTF8')) AS empreinte FROM lignes
), totaux AS (
  SELECT t.nom, count(e.empreinte) AS effectif,
    encode(sha256(coalesce(string_agg(e.empreinte, ''::bytea ORDER BY e.empreinte), ''::bytea)), 'hex') AS empreinte
  FROM tables_attendues t LEFT JOIN empreintes e USING (nom)
  GROUP BY t.nom
)
SELECT jsonb_build_object(
  'lecture_complete', (SELECT bool_and(NOT row_security_active(format('public.%I', nom)::regclass)) FROM tables_attendues),
  'tables', jsonb_object_agg(nom, jsonb_build_object('lignes', effectif, 'sha256', empreinte)),
  'sha256', encode(sha256(convert_to(string_agg(nom || '=' || effectif || '=' || empreinte,
     ',' ORDER BY nom COLLATE "C"), 'UTF8')), 'hex')
) AS bilan FROM totaux;
COMMIT;
