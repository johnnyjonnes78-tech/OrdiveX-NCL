-- OrdiveX — Doublons de lignes de stock : diagnostic AVANT décision.
--
-- À exécuter quand supabase_activer_stock_sans_blocage.sql s'arrête sur
-- « N produit(s) ont plusieurs lignes de stock ».
--
-- LECTURE SEULE : aucune écriture, aucune quantité modifiée. Le script classe
-- chaque produit concerné pour distinguer ce qui se règle sans risque de ce
-- qui exige un comptage physique. Aucune donnée de patient n'est lue.
--
-- Un doublon vient en général d'un ancien identifiant auto-incrémenté
-- coexistant avec l'identifiant déterministe des versions récentes. Les deux
-- lignes ne s'additionnent JAMAIS : l'une décrit le stock, l'autre est un
-- résidu. Il faut identifier laquelle.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';

WITH doublons AS (
  SELECT "productId" AS pid, count(*) AS nb_lignes,
         sum(quantity) AS somme_lignes,
         count(*) FILTER (WHERE coalesce(quantity,0) = 0) AS lignes_a_zero,
         max(quantity) AS plus_grande,
         jsonb_agg(jsonb_build_object('id', id, 'quantite', quantity)
                   ORDER BY quantity DESC NULLS LAST, id) AS detail
  FROM public.stock
  WHERE "productId" IS NOT NULL
  GROUP BY "productId"
  HAVING count(*) > 1
), avec_lots AS (
  SELECT d.*,
    p.name AS medicament,
    p.code AS code_produit,
    (SELECT coalesce(sum(l.quantity) FILTER (WHERE l.status IN ('active','blocked','recalled')), 0)
       FROM public.lots l WHERE l."productId" = d.pid) AS total_lots,
    (SELECT count(*) FROM public.lots l WHERE l."productId" = d.pid) AS nb_lots
  FROM doublons d
  LEFT JOIN public.products p ON p.id = d.pid
)
SELECT
  pid                AS identifiant_produit,
  coalesce(medicament, '(fiche absente)') AS medicament,
  coalesce(code_produit, '—')             AS code,
  nb_lignes          AS lignes_de_stock,
  detail             AS lignes_detaillees,
  total_lots         AS total_des_lots,
  nb_lots            AS nombre_de_lots,
  CASE
    WHEN nb_lignes - lignes_a_zero = 0 THEN
      'TOUTES A ZERO — aucune quantite en jeu, suppression des doublons sans risque'
    WHEN nb_lignes - lignes_a_zero = 1 AND nb_lots > 0 AND plus_grande = total_lots THEN
      'SANS RISQUE — une seule ligne non nulle, egale au total des lots'
    WHEN nb_lignes - lignes_a_zero = 1 THEN
      'PROBABLE — une seule ligne non nulle, mais elle ne correspond pas aux lots : verifier'
    WHEN nb_lots > 0 AND plus_grande = total_lots THEN
      'A ARBITRER — plusieurs lignes non nulles, une seule egale au total des lots'
    ELSE
      'COMPTAGE REQUIS — plusieurs lignes non nulles, aucune ne correspond aux lots'
  END AS situation
FROM avec_lots
ORDER BY (nb_lignes - lignes_a_zero) DESC, pid;

-- Synthèse : combien de cas se règlent sans risque, combien exigent un comptage.
WITH doublons AS (
  SELECT "productId" AS pid, count(*) AS nb_lignes,
         count(*) FILTER (WHERE coalesce(quantity,0) = 0) AS lignes_a_zero,
         max(quantity) AS plus_grande
  FROM public.stock WHERE "productId" IS NOT NULL
  GROUP BY "productId" HAVING count(*) > 1
), classe AS (
  SELECT d.*,
    (SELECT coalesce(sum(l.quantity) FILTER (WHERE l.status IN ('active','blocked','recalled')), 0)
       FROM public.lots l WHERE l."productId" = d.pid) AS total_lots,
    (SELECT count(*) FROM public.lots l WHERE l."productId" = d.pid) AS nb_lots
  FROM doublons d
)
SELECT
  count(*) AS produits_en_doublon,
  count(*) FILTER (WHERE nb_lignes - lignes_a_zero = 0) AS toutes_a_zero,
  count(*) FILTER (WHERE nb_lignes - lignes_a_zero = 1 AND nb_lots > 0 AND plus_grande = total_lots) AS sans_risque,
  count(*) FILTER (WHERE nb_lignes - lignes_a_zero = 1 AND NOT (nb_lots > 0 AND plus_grande = total_lots)) AS a_verifier,
  count(*) FILTER (WHERE nb_lignes - lignes_a_zero > 1) AS plusieurs_non_nulles
FROM classe;

COMMIT;
