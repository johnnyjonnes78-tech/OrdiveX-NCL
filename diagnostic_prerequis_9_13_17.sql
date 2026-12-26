-- OrdiveX 9.13.17 — Diagnostic des prérequis d'une pharmacie
-- LECTURE SEULE : aucune donnée n'est lue, modifiée ni supprimée. Seuls le
-- catalogue du schéma et les droits sont consultés.
-- À exécuter dans le SQL Editor de la pharmacie à vérifier.
--
-- Répond à une seule question : « cette pharmacie a-t-elle besoin d'une
-- migration pour que la version 9.13.17 fonctionne pleinement ? »

SET LOCAL search_path = pg_catalog, public;

WITH attendu(nom) AS (
  VALUES ('products'),('stock'),('lots'),('movements'),('suppliers'),('purchaseOrders'),
         ('sales'),('saleItems'),('patients'),('prescriptions'),('alerts'),('cashRegister'),
         ('auditLog'),('settings'),('app_users'),('returns'),('invoices'),('shifts'),
         ('prep_transfers'),('insurances'),('insurancePayments'),('stockValueSnapshots'),
         ('inventories'),('inventoryAdjustments')
),
tables_absentes AS (
  SELECT string_agg(nom, ', ' ORDER BY nom) AS liste
  FROM attendu WHERE to_regclass(format('public.%I', nom)) IS NULL
),
sans_droits AS (
  SELECT string_agg(nom, ', ' ORDER BY nom) AS liste
  FROM attendu
  WHERE to_regclass(format('public.%I', nom)) IS NOT NULL
    AND NOT has_table_privilege('authenticated', format('public.%I', nom), 'SELECT')
),
colonne AS (
  SELECT column_name FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'cashRegister'
)
SELECT * FROM (
  -- 1. Le stock peut-il se synchroniser ? (prérequis antérieur à 9.13.17)
  SELECT 1 AS ordre, 'Fonction de stock (ordivex_stock_apply)' AS controle,
    CASE WHEN to_regprocedure('public.ordivex_stock_apply(jsonb)') IS NOT NULL
      THEN 'OK' ELSE 'MANQUANT' END AS etat,
    CASE WHEN to_regprocedure('public.ordivex_stock_apply(jsonb)') IS NOT NULL
      THEN 'Le stock se synchronise.'
      ELSE 'BLOQUANT POUR LE STOCK : executer migration_stock_9_13_8.sql. '
        || 'Le reste (ventes, patients, reglages) se synchronise malgre tout depuis 9.13.17.'
    END AS action

  UNION ALL
  -- 2. La seule colonne qui a une conséquence fonctionnelle visible
  SELECT 2, 'Categorie des mouvements de caisse (cashRegister.category)',
    CASE WHEN EXISTS (SELECT 1 FROM colonne WHERE column_name = 'category')
      THEN 'OK' ELSE 'MANQUANT' END,
    CASE WHEN EXISTS (SELECT 1 FROM colonne WHERE column_name = 'category')
      THEN 'Les journaux de caisse concordent entre postes apres mise a jour.'
      ELSE 'A MIGRER : executer migration_caisse_colonnes_9_13_17.sql. '
        || 'Sans elle, les salaires et avances RH saisis sur un poste apparaissent '
        || 'dans le journal de caisse des AUTRES postes.'
    END

  UNION ALL
  -- 3. Détail des mouvements : aucun impact fonctionnel aujourd'hui
  SELECT 3, 'Detail des mouvements de caisse (4 colonnes)',
    CASE WHEN (SELECT count(*) FROM colonne
               WHERE column_name IN ('subCategory','description','employeeId','createdAt')) = 4
      THEN 'OK' ELSE 'PARTIEL' END,
    CASE WHEN (SELECT count(*) FROM colonne
               WHERE column_name IN ('subCategory','description','employeeId','createdAt')) = 4
      THEN 'Detail complet transmis entre postes.'
      ELSE 'FACULTATIF : ces champs ne sont lus que par le module RH, qui reste local. '
        || 'Aucune perte fonctionnelle. migration_caisse_colonnes_9_13_17.sql les ajoute.'
    END

  UNION ALL
  -- 4. Une table absente = cette table ne se synchronise jamais
  SELECT 4, 'Tables synchronisees (24 attendues)',
    CASE WHEN (SELECT liste FROM tables_absentes) IS NULL THEN 'OK' ELSE 'MANQUANT' END,
    CASE WHEN (SELECT liste FROM tables_absentes) IS NULL
      THEN 'Toutes les tables attendues sont presentes.'
      ELSE 'BLOQUANT POUR CES TABLES : ' || (SELECT liste FROM tables_absentes)
        || '. Comparer avec supabase_installation_complete_nouvelle_pharmacie.sql.'
    END

  UNION ALL
  -- 5. Une table sans droit de lecture est invisible pour l'application
  SELECT 5, 'Droits de lecture du role authenticated',
    CASE WHEN (SELECT liste FROM sans_droits) IS NULL THEN 'OK' ELSE 'MANQUANT' END,
    CASE WHEN (SELECT liste FROM sans_droits) IS NULL
      THEN 'L''application peut lire toutes les tables.'
      ELSE 'BLOQUANT : aucun droit sur ' || (SELECT liste FROM sans_droits)
        || '. Accorder SELECT, INSERT, UPDATE, DELETE au role authenticated.'
    END
) AS resultat
ORDER BY ordre;
