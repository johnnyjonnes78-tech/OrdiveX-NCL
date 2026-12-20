-- OrdiveX 9.13.8. Exécuter dans le SQL Editor du projet après la préparation.
-- Une ligne de synthèse. Aucun nom de poste ou enregistrement métier n'est lu.
-- Le droit SELECT ne suffit pas à vérifier l'accès de la session de la caisse.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '10s';
WITH cibles(nom) AS (
  VALUES ('invoices'), ('shifts'), ('insurances'), ('insurancePayments'),
         ('inventories'), ('inventoryAdjustments')
), controle AS (
  SELECT nom, c.oid,
    has_table_privilege('authenticated', c.oid, 'SELECT') AS lecture,
    c.relrowsecurity AND EXISTS (
      SELECT FROM pg_policy p WHERE p.polrelid = c.oid
        AND p.polname = 'ordivex_terminal' AND NOT p.polpermissive
        AND p.polcmd = '*' AND 'authenticated'::regrole = ANY (p.polroles)
    ) AS filtre
  FROM cibles
  LEFT JOIN pg_class c ON c.relname = nom
    AND c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p')
), fonctions AS (
  SELECT to_regprocedure('public.ordivex_stock_apply(jsonb)') AS stock
)
SELECT (SELECT count(*) FROM ordivex_private.terminals WHERE enabled) AS postes_enregistres,
  (public.ordivex_terminal_status()->>'enforced')::boolean AS controle_actif,
  stock IS NOT NULL AS fonction_stock_presente,
  coalesce(has_function_privilege('authenticated',stock,'EXECUTE'),false) AS execution_stock,
  ARRAY(SELECT nom FROM controle WHERE oid IS NULL ORDER BY nom) AS tables_absentes,
  ARRAY(SELECT nom FROM controle WHERE oid IS NOT NULL AND NOT lecture ORDER BY nom) AS sans_lecture,
  ARRAY(SELECT nom FROM controle WHERE oid IS NOT NULL AND NOT filtre ORDER BY nom) AS sans_filtre_poste
FROM fonctions;
COMMIT;
