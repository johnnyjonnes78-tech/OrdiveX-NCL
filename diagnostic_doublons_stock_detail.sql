-- OrdiveX — Doublons de stock : identifier la ligne que la caisse utilise.
--
-- LECTURE SEULE. À exécuter après diagnostic_doublons_stock.sql quand des
-- produits restent « à arbitrer » ou « comptage requis ».
--
-- Critère décisif, indépendant des quantités : depuis la version 9.13.8,
-- l'application calcule l'identifiant d'une ligne de stock de façon
-- déterministe — identifiant = 2^52 + identifiant du produit, soit
-- 4503599627370496 + productId (voir stockKey() dans js/stock-ledger.js).
-- Une ligne portant cet identifiant est celle que les caisses écrivent
-- aujourd'hui ; une ligne à petit identifiant est un reliquat de l'ancienne
-- numérotation automatique, conservé par une synchronisation ancienne.
--
-- La colonne « ligne_courante » dit, pour chaque ligne, si c'est celle de
-- l'application actuelle. La colonne « decision » propose la conduite à tenir.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';

WITH doublons AS (
  SELECT "productId" AS pid
  FROM public.stock WHERE "productId" IS NOT NULL
  GROUP BY "productId" HAVING count(*) > 1
), lignes AS (
  SELECT s.id, s."productId" AS pid, s.quantity,
         (s.id = 4503599627370496 + s."productId") AS ligne_courante
  FROM public.stock s JOIN doublons d ON d.pid = s."productId"
), totaux AS (
  SELECT d.pid,
    (SELECT coalesce(sum(l.quantity) FILTER (WHERE l.status IN ('active','blocked','recalled')), 0)
       FROM public.lots l WHERE l."productId" = d.pid) AS total_lots,
    (SELECT count(*) FROM public.lots l WHERE l."productId" = d.pid) AS nb_lots,
    count(*) FILTER (WHERE ligne_courante) AS nb_lignes_courantes,
    count(*) AS nb_lignes
  FROM doublons d JOIN lignes ON lignes.pid = d.pid
  GROUP BY d.pid
)
SELECT
  t.pid AS identifiant_produit,
  coalesce(p.name, '(fiche absente)') AS medicament,
  t.total_lots AS total_des_lots,
  t.nb_lots    AS nombre_de_lots,
  jsonb_agg(jsonb_build_object(
    'id', l.id, 'quantite', l.quantity,
    'ligne_courante', l.ligne_courante,
    'egale_aux_lots', l.quantity IS NOT DISTINCT FROM t.total_lots
  ) ORDER BY l.ligne_courante DESC, l.quantity DESC NULLS LAST) AS lignes,
  CASE
    WHEN t.nb_lignes_courantes = 1 THEN
      'CLAIR — garder la ligne_courante (celle que les caisses ecrivent), supprimer l autre'
    -- Lots à zéro alors qu'une ligne porte des unités : garder la ligne à zéro
    -- ferait disparaître ces unités. La résolution refuse ce cas, le
    -- diagnostic doit l'annoncer pareil.
    WHEN t.nb_lignes_courantes = 0 AND t.total_lots = 0
         AND max(l.quantity) FILTER (WHERE l.quantity IS DISTINCT FROM t.total_lots) > 0 THEN
      'A DECIDER — lots a zero mais une ligne porte des unites : les conserver et creer un lot, ou compter'
    WHEN t.nb_lignes_courantes = 0 AND t.nb_lots > 0
         AND count(*) FILTER (WHERE l.quantity IS NOT DISTINCT FROM t.total_lots) = 1 THEN
      'CLAIR — aucune ligne courante, garder celle egale au total des lots'
    WHEN t.nb_lignes_courantes > 1 THEN
      'ANORMAL — plusieurs lignes portent l identifiant courant, ne rien faire sans analyse'
    ELSE
      'COMPTAGE REQUIS — aucun critere ne tranche, compter physiquement en rayon'
  END AS decision
FROM totaux t
JOIN lignes l ON l.pid = t.pid
LEFT JOIN public.products p ON p.id = t.pid
GROUP BY t.pid, p.name, t.total_lots, t.nb_lots, t.nb_lignes_courantes
ORDER BY t.nb_lignes_courantes DESC, t.pid;

-- Synthèse de décision.
WITH doublons AS (
  SELECT "productId" AS pid FROM public.stock WHERE "productId" IS NOT NULL
  GROUP BY "productId" HAVING count(*) > 1
), lignes AS (
  SELECT s.id, s."productId" AS pid, s.quantity,
         (s.id = 4503599627370496 + s."productId") AS ligne_courante
  FROM public.stock s JOIN doublons d ON d.pid = s."productId"
), totaux AS (
  SELECT d.pid,
    (SELECT coalesce(sum(l2.quantity) FILTER (WHERE l2.status IN ('active','blocked','recalled')), 0)
       FROM public.lots l2 WHERE l2."productId" = d.pid) AS total_lots,
    (SELECT count(*) FROM public.lots l2 WHERE l2."productId" = d.pid) AS nb_lots,
    count(*) FILTER (WHERE l.ligne_courante) AS nb_lignes_courantes,
    count(*) FILTER (WHERE l.quantity IS NOT DISTINCT FROM
      (SELECT coalesce(sum(l3.quantity) FILTER (WHERE l3.status IN ('active','blocked','recalled')), 0)
         FROM public.lots l3 WHERE l3."productId" = d.pid)) AS nb_egales_aux_lots
  FROM doublons d JOIN lignes l ON l.pid = d.pid
  GROUP BY d.pid
)
SELECT count(*) AS produits_en_doublon,
  count(*) FILTER (WHERE nb_lignes_courantes = 1) AS tranchable_par_identifiant,
  count(*) FILTER (WHERE nb_lignes_courantes = 0 AND nb_lots > 0 AND nb_egales_aux_lots = 1) AS tranchable_par_les_lots,
  count(*) FILTER (WHERE nb_lignes_courantes > 1) AS anormal,
  count(*) FILTER (WHERE nb_lignes_courantes = 0 AND NOT (nb_lots > 0 AND nb_egales_aux_lots = 1)) AS comptage_requis
FROM totaux;

COMMIT;
