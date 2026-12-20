-- OrdiveX 9.13.11 | SQL Editor de la pharmacie concernée uniquement.
-- Exécuter tout le fichier. Résultat agrégé, aucune donnée de patient.
-- Les écarts de cette photo serveur se comparent au contrôle local de la même caisse.
-- Les indicateurs peuvent se recouper. Ne pas additionner les colonnes.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';
WITH soldes AS (
  SELECT "productId" AS pid, count(*) AS lignes,
    CASE WHEN count(*)=1 THEN min(quantity) END AS qte
  FROM public.stock GROUP BY "productId"
), lots AS (
  SELECT "productId" AS pid, count(*) AS lignes,
    count(*) FILTER (WHERE status IN ('active','blocked','recalled')) AS physiques,
    coalesce(sum(quantity) FILTER (WHERE status IN ('active','blocked','recalled')),0) AS total,
    count(*) FILTER (WHERE quantity IS NULL OR quantity<0) AS invalides,
    count(*) FILTER (WHERE quantity>0 AND (status IS NULL OR status NOT IN ('active','blocked','recalled'))) AS exclus_positifs
  FROM public.lots GROUP BY "productId"
), produits AS (
  SELECT s.lignes AS nb_soldes, s.qte, l.lignes AS nb_lots, l.total, l.physiques,
    CASE
      WHEN s.lignes>1 THEN 'doublon'
      WHEN s.lignes IS NULL AND l.lignes IS NULL THEN 'vierge'
      WHEN s.lignes IS NULL THEN 'absent'
      WHEN s.qte IS NULL OR s.qte<0 THEN 'invalide'
      WHEN l.lignes IS NOT NULL AND s.qte<l.total THEN 'inferieur'
      WHEN l.lignes IS NOT NULL AND s.qte>l.total THEN 'superieur'
      ELSE 'autre'
    END AS motif
  FROM public.products p LEFT JOIN soldes s ON s.pid=p.id LEFT JOIN lots l ON l.pid=p.id
), schema_inventaire AS (
  SELECT to_regclass('public.inventories') AS inv,
    to_regclass('public."inventoryAdjustments"') AS ajust,
    to_regprocedure('public.ordivex_stock_apply(jsonb)') AS fonction
)
SELECT count(*) AS fiches,
  (SELECT count(*) FROM public.stock) AS soldes,
  (SELECT count(*) FROM public.lots) AS lots,
  (SELECT count(*) FROM public.movements) AS mouvements,
  (SELECT count(*) FROM soldes WHERE pid IS NOT NULL AND lignes>1) AS identifiants_avec_doublons,
  (SELECT coalesce(sum(lignes-1),0) FROM soldes WHERE pid IS NOT NULL AND lignes>1) AS lignes_de_solde_en_surplus,
  (SELECT count(*) FROM public.stock WHERE "productId" IS NULL) AS soldes_sans_identifiant,
  count(*) FILTER (WHERE motif='vierge') AS fiches_sans_solde_ni_lot,
  count(*) FILTER (WHERE motif='doublon') AS produits_plusieurs_soldes,
  count(*) FILTER (WHERE motif IN ('absent','invalide','inferieur','superieur')) AS produits_a_rapprocher,
  count(*) FILTER (WHERE motif='absent') AS lots_sans_solde_produits,
  count(*) FILTER (WHERE motif='invalide') AS soldes_invalides,
  count(*) FILTER (WHERE motif='inferieur') AS solde_inferieur_aux_lots,
  count(*) FILTER (WHERE motif='superieur') AS solde_superieur_aux_lots,
  count(*) FILTER (WHERE qte=0 AND total>0) AS solde_zero_avec_lots_positifs,
  count(*) FILTER (WHERE qte>0 AND coalesce(physiques,0)=0) AS solde_positif_sans_lot_physique,
  (SELECT coalesce(sum(invalides),0) FROM lots) AS lots_quantite_invalide,
  (SELECT coalesce(sum(exclus_positifs),0) FROM lots) AS lots_positifs_statut_exclu,
  (SELECT count(*) FROM public.stock s WHERE NOT EXISTS (SELECT FROM public.products p WHERE p.id=s."productId")) AS soldes_sans_fiche,
  (SELECT count(*) FROM public.lots l WHERE NOT EXISTS (SELECT FROM public.products p WHERE p.id=l."productId")) AS lots_sans_fiche,
  (SELECT count(*) FROM public.stock s WHERE to_jsonb(s)->>'lastMovementId' IS NULL) AS soldes_sans_dernier_lien,
  (SELECT count(*) FROM public.movements m WHERE to_jsonb(m)->>'stockBefore' IS NULL) AS mouvements_sans_depart,
  EXISTS(SELECT FROM pg_catalog.pg_attribute WHERE attrelid='public.stock'::regclass
    AND attname='lastMovementId' AND NOT attisdropped) AS colonne_dernier_mouvement,
  EXISTS(SELECT FROM pg_catalog.pg_attribute WHERE attrelid='public.movements'::regclass
    AND attname='stockBefore' AND NOT attisdropped) AS colonne_solde_depart,
  (SELECT inv IS NOT NULL FROM schema_inventaire) AS inventaires_presents,
  (SELECT ajust IS NOT NULL FROM schema_inventaire) AS ajustements_presents,
  (SELECT coalesce(has_table_privilege('authenticated',inv,'SELECT') AND
                   has_table_privilege('authenticated',ajust,'SELECT'),false) FROM schema_inventaire) AS lecture_inventaires_accordee,
  (SELECT fonction IS NOT NULL FROM schema_inventaire) AS fonction_stock_presente,
  (SELECT coalesce(has_function_privilege('authenticated',fonction,'EXECUTE'),false)
   FROM schema_inventaire) AS execution_stock_accordee
FROM produits;
COMMIT;
