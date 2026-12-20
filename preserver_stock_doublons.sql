-- OrdiveX — Doublons de stock : PRÉSERVER les unités affichées.
--
-- Pour les produits que resoudre_doublons_stock.sql refuse parce qu'aucun lot
-- ne justifie les unités enregistrées. Choix du 20/12/2026 : ne pas perdre le
-- stock.
--
-- ══════════════════════════════════════════════════════════════════════════
--  PAR DÉFAUT CE SCRIPT NE MODIFIE RIEN : il affiche le plan et s'annule.
--  Mettre 'oui' ci-dessous APRÈS avoir lu le plan pour appliquer.
-- ══════════════════════════════════════════════════════════════════════════
--
-- CE QU'IL FAIT, par produit en doublon :
--   1. Conserve la ligne de stock portant le PLUS d'unités, archive l'autre.
--   2. Recomplète un lot pour que la somme des lots égale ce solde. Sans
--      cela le solde serait « orphelin » : la caisse ne peut pas vendre un
--      produit sans lot (elle puise dans les lots), et ordivex_stock_apply
--      refuserait toute opération suivante avec « Écart stock et lots »,
--      bloquant la file d'envoi de toute la pharmacie.
--      Le lot choisi est un lot ACTIF existant, celui dont la péremption
--      valide est la plus proche (règle premier périmé, premier sorti) — on
--      réutilise ainsi une péremption déjà saisie par la pharmacie plutôt
--      que d'en inventer une. Si aucun lot actif n'existe, un lot
--      « REGUL-<date> » est créé sans péremption, à compléter sur place.
--
-- RIEN N'EST PERDU : la ligne supprimée et l'état du lot avant modification
-- sont copiés dans ordivex_private.stock_doublons_archive.
--
-- À FAIRE ENSUITE EN PHARMACIE : compter physiquement ces produits. Les
-- quantités rétablies proviennent d'un solde que plus aucun lot ne justifiait.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- ►►► METTRE 'oui' POUR APPLIQUER RÉELLEMENT ◄◄◄
SET LOCAL ordivex.appliquer = 'non';

CREATE SCHEMA IF NOT EXISTS ordivex_private;
CREATE TABLE IF NOT EXISTS ordivex_private.stock_doublons_archive (
  archive_id   bigserial PRIMARY KEY,
  archive_le   timestamptz NOT NULL DEFAULT clock_timestamp(),
  product_id   bigint,
  ligne_gardee bigint,
  motif        text,
  ligne        jsonb NOT NULL
);

CREATE TEMPORARY TABLE plan_preservation ON COMMIT DROP AS
WITH doublons AS (
  SELECT "productId" AS pid FROM public.stock WHERE "productId" IS NOT NULL
  GROUP BY "productId" HAVING count(*) > 1
), soldes AS (
  SELECT d.pid,
    (SELECT s.id FROM public.stock s WHERE s."productId" = d.pid
       ORDER BY s.quantity DESC NULLS LAST, s.id LIMIT 1) AS ligne_gardee,
    (SELECT max(s.quantity) FROM public.stock s WHERE s."productId" = d.pid) AS solde_garde,
    (SELECT coalesce(sum(l.quantity) FILTER (WHERE l.status IN ('active','blocked','recalled')), 0)
       FROM public.lots l WHERE l."productId" = d.pid) AS total_lots
  FROM doublons d
)
SELECT s.*,
  s.solde_garde - s.total_lots AS manque,
  -- Lot actif a recompleter : peremption valide la plus proche d'abord.
  (SELECT l.id FROM public.lots l
     WHERE l."productId" = s.pid AND l.status = 'active'
     -- NULLS LAST : sans cela une péremption absente (NULL) remonterait en
     -- tête du tri DESC et on recompléterait un lot sans date plutôt qu'un
     -- lot correctement daté par la pharmacie.
     ORDER BY (l."expiryDate" ~ '^\d{4}-\d{2}-\d{2}') DESC NULLS LAST,
              l."expiryDate" NULLS LAST, l.id
     LIMIT 1) AS lot_cible
FROM soldes s;

-- 1) Plan.
SELECT p.pid AS identifiant_produit,
  pr.name AS medicament,
  p.solde_garde AS solde_conserve,
  p.total_lots  AS total_lots_actuel,
  p.manque      AS a_recompleter,
  p.ligne_gardee AS ligne_conservee,
  (SELECT jsonb_agg(jsonb_build_object('id', s.id, 'qte', s.quantity))
     FROM public.stock s WHERE s."productId" = p.pid AND s.id <> p.ligne_gardee) AS lignes_supprimees,
  CASE WHEN p.manque <= 0 THEN 'rien a recompleter'
       WHEN p.lot_cible IS NOT NULL THEN 'lot ' || p.lot_cible || ' porte a ' ||
            ((SELECT quantity FROM public.lots WHERE id = p.lot_cible) + p.manque)
       ELSE 'nouveau lot REGUL de ' || p.manque END AS action_sur_les_lots
FROM plan_preservation p JOIN public.products pr ON pr.id = p.pid
ORDER BY p.pid;

-- 2) Archiver puis supprimer la ligne de stock en trop.
WITH actifs AS (
  SELECT pid, ligne_gardee FROM plan_preservation
  WHERE current_setting('ordivex.appliquer', true) = 'oui'
), archivees AS (
  INSERT INTO ordivex_private.stock_doublons_archive(product_id, ligne_gardee, motif, ligne)
  SELECT a.pid, a.ligne_gardee, 'doublon retire, unites preservees sur la ligne gardee', to_jsonb(s)
  FROM actifs a JOIN public.stock s ON s."productId" = a.pid AND s.id <> a.ligne_gardee
  RETURNING product_id, (ligne->>'id')::bigint AS id_supprime
)
DELETE FROM public.stock s USING archivees a
WHERE s.id = a.id_supprime AND s."productId" = a.product_id;

-- 3) Archiver l'etat du lot cible avant de le recompleter.
INSERT INTO ordivex_private.stock_doublons_archive(product_id, ligne_gardee, motif, ligne)
SELECT p.pid, p.ligne_gardee, 'lot recomplete pour justifier le solde conserve', to_jsonb(l)
FROM plan_preservation p JOIN public.lots l ON l.id = p.lot_cible
WHERE current_setting('ordivex.appliquer', true) = 'oui' AND p.manque > 0;

-- 4) Recompleter le lot existant.
UPDATE public.lots l
SET quantity = l.quantity + p.manque,
    "initialQuantity" = greatest(coalesce(l."initialQuantity", 0), l.quantity + p.manque),
    "updatedAt" = greatest(coalesce(l."updatedAt", 0) + 1,
                           floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint)
FROM plan_preservation p
WHERE l.id = p.lot_cible AND p.manque > 0
  AND current_setting('ordivex.appliquer', true) = 'oui';

-- 5) Produits sans aucun lot actif : en creer un, sans peremption inventee.
INSERT INTO public.lots (id, "productId", "lotNumber", quantity, "initialQuantity",
                         status, location, "receiptDate", "updatedAt")
SELECT (4503599627370496 + p.pid * 7 + 1)::bigint, p.pid,
       'REGUL-' || to_char(clock_timestamp(), 'YYYY-MM-DD'),
       p.manque, p.manque, 'active', 'rayon',
       to_char(clock_timestamp(), 'YYYY-MM-DD'),
       floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint
FROM plan_preservation p
WHERE p.manque > 0 AND p.lot_cible IS NULL
  AND current_setting('ordivex.appliquer', true) = 'oui'
  AND NOT EXISTS (SELECT 1 FROM public.lots x WHERE x.id = (4503599627370496 + p.pid * 7 + 1)::bigint);

-- 6) Controle final : solde et lots doivent concorder pour chaque produit traite.
SELECT current_setting('ordivex.appliquer', true) AS mode,
  (SELECT count(*) FROM plan_preservation) AS produits_traites,
  (SELECT count(*) FROM (SELECT "productId" FROM public.stock WHERE "productId" IS NOT NULL
     GROUP BY "productId" HAVING count(*)>1) r) AS doublons_restants,
  (SELECT count(*) FROM plan_preservation p
     WHERE (SELECT quantity FROM public.stock WHERE id = p.ligne_gardee)
        <> (SELECT coalesce(sum(l.quantity) FILTER (WHERE l.status IN ('active','blocked','recalled')),0)
              FROM public.lots l WHERE l."productId" = p.pid)) AS encore_en_ecart;

DO $fin$
BEGIN
  IF coalesce(current_setting('ordivex.appliquer', true), 'non') <> 'oui' THEN
    RAISE EXCEPTION 'SIMULATION — rien n''a ete modifie. Relisez le plan, puis mettez ordivex.appliquer a ''oui''.';
  END IF;
END;
$fin$;

COMMIT;
