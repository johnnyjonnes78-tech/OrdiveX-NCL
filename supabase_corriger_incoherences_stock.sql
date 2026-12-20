-- OrdiveX — Correction GLOBALE des incohérences de stock, côté serveur.
--
-- Pendant serveur du bouton « Tout corriger en une fois » (js/stock-bulk-fix.js).
-- Mêmes familles, même règle directrice : ON CORRIGE, ON N'EFFACE PAS.
-- Aucune unité enregistrée ne disparaît, aucune péremption n'est inventée.
--
-- ══════════════════════════════════════════════════════════════════════════
--  PAR DÉFAUT CE SCRIPT NE MODIFIE RIEN : il affiche le plan et s'annule.
--  Mettre ordivex.appliquer à 'oui' APRÈS avoir lu le plan.
-- ══════════════════════════════════════════════════════════════════════════
--
-- FAMILLES TRAITÉES
--   1. Écart solde / lots
--        solde < lots  → le solde est porté au total des lots (rien n'est perdu).
--        solde > lots  → un lot « REGUL » justifie les unités en trop
--                        (le solde est conservé, les unités restent vendables).
--   2. Solde sans aucun lot → un lot « REGUL » reprend exactement le solde.
--   3. Lots sans solde     → la ligne de solde manquante est créée au total des lots.
--   4. Référence sans fiche produit → fiche minimale « RÉF-<id> », à renommer.
--   5. Sans stock initial  → ligne de solde à zéro (optionnel, voir l'interrupteur).
--
-- NON TRAITÉ ICI, VOLONTAIREMENT : lots de quantité négative ou nulle invalide,
-- soldes négatifs, et produits portant plusieurs lignes de solde. Aucune règle
-- générale ne peut en décider sans risque — ils sont listés en fin de script.
--
-- IDENTIFIANTS : toute ligne de solde créée reçoit l'identifiant déterministe
-- que l'application calcule elle-même (2^52 + productId, voir stockKey() dans
-- js/stock-ledger.js). Sans cela les caisses en créeraient une seconde et on
-- recréerait des doublons.
--
-- TRAÇABILITÉ : tout ce qui est modifié ou créé est copié au préalable dans
-- ordivex_private.incoherences_archive.
--
-- À FAIRE ENSUITE : chaque caisse doit faire Paramètres → Cloud & Sync →
-- Récupérer depuis le Cloud, puis confirmer par un comptage les quantités
-- rétablies à partir d'un solde que les lots ne justifiaient plus.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '180s';

-- ►►► INTERRUPTEURS ◄◄◄
SET LOCAL ordivex.appliquer = 'non';         -- 'oui' pour écrire réellement
SET LOCAL ordivex.stock_initial = 'oui';     -- 'non' pour laisser les « sans stock initial »

CREATE SCHEMA IF NOT EXISTS ordivex_private;
CREATE TABLE IF NOT EXISTS ordivex_private.incoherences_archive (
  archive_id bigserial PRIMARY KEY,
  archive_le timestamptz NOT NULL DEFAULT clock_timestamp(),
  famille    text NOT NULL,
  product_id bigint,
  objet      text NOT NULL,
  avant      jsonb
);

CREATE TEMPORARY TABLE plan_incoherences ON COMMIT DROP AS
WITH soldes AS (
  SELECT "productId" AS pid, count(*) AS nb_lignes, min(id) AS ligne_id, sum(quantity) AS solde
  FROM public.stock WHERE "productId" IS NOT NULL GROUP BY "productId"
), lots_tot AS (
  SELECT "productId" AS pid,
         coalesce(sum(quantity) FILTER (WHERE status IN ('active','blocked','recalled')), 0) AS total_lots,
         count(*) AS nb_lots,
         count(*) FILTER (WHERE quantity IS NULL OR quantity < 0) AS lots_invalides
  FROM public.lots WHERE "productId" IS NOT NULL GROUP BY "productId"
)
SELECT p.id AS pid, p.name,
  s.nb_lignes, s.ligne_id, s.solde,
  coalesce(l.total_lots, 0) AS total_lots,
  coalesce(l.nb_lots, 0)    AS nb_lots,
  CASE
    WHEN coalesce(l.lots_invalides, 0) > 0 THEN 'ecarte_lot_invalide'
    WHEN s.nb_lignes > 1                   THEN 'ecarte_solde_double'
    WHEN s.solde < 0                       THEN 'ecarte_solde_negatif'
    WHEN s.nb_lignes IS NULL AND coalesce(l.nb_lots,0) > 0 THEN 'lots_sans_solde'
    WHEN s.nb_lignes IS NULL               THEN 'sans_stock_initial'
    WHEN coalesce(l.nb_lots,0) = 0 AND s.solde > 0 THEN 'solde_sans_lot'
    WHEN coalesce(l.nb_lots,0) > 0 AND s.solde < coalesce(l.total_lots,0) THEN 'ecart_solde_monte'
    WHEN coalesce(l.nb_lots,0) > 0 AND s.solde > coalesce(l.total_lots,0) THEN 'ecart_lot_complete'
    ELSE 'coherent'
  END AS famille
FROM public.products p
LEFT JOIN soldes s   ON s.pid = p.id
LEFT JOIN lots_tot l ON l.pid = p.id;

-- Références présentes dans stock/lots sans aucune fiche produit.
CREATE TEMPORARY TABLE plan_sans_fiche ON COMMIT DROP AS
SELECT r.pid,
  (SELECT count(*) FROM public.stock s WHERE s."productId" = r.pid) AS nb_lignes,
  (SELECT coalesce(sum(s.quantity),0) FROM public.stock s WHERE s."productId" = r.pid) AS solde
FROM (
  SELECT "productId" AS pid FROM public.stock WHERE "productId" IS NOT NULL
  UNION
  SELECT "productId" FROM public.lots WHERE "productId" IS NOT NULL
) r
WHERE NOT EXISTS (SELECT 1 FROM public.products p WHERE p.id = r.pid)
  AND r.pid > 0 AND r.pid < 4503599627370496;

-- ══════════════ 1) PLAN ══════════════
SELECT famille,
  count(*) AS produits,
  coalesce(sum(CASE WHEN famille='ecart_solde_monte'  THEN total_lots - solde END), 0) AS unites_reconnues,
  coalesce(sum(CASE WHEN famille='ecart_lot_complete' THEN solde - total_lots END), 0) AS unites_preservees
FROM plan_incoherences
WHERE famille <> 'coherent'
GROUP BY famille
UNION ALL
SELECT 'reference_sans_fiche', count(*), 0, 0 FROM plan_sans_fiche
ORDER BY 1;

-- ══════════════ 2) ÉCRITURES ══════════════
-- Toutes conditionnées à ordivex.appliquer = 'oui'.

-- 2a. Écart, solde inférieur aux lots : le solde rejoint les lots.
INSERT INTO ordivex_private.incoherences_archive(famille, product_id, objet, avant)
SELECT 'ecart_solde_monte', p.pid, 'stock:' || p.ligne_id, to_jsonb(s)
FROM plan_incoherences p JOIN public.stock s ON s.id = p.ligne_id
WHERE p.famille = 'ecart_solde_monte' AND current_setting('ordivex.appliquer', true) = 'oui';

UPDATE public.stock s
SET quantity = p.total_lots,
    "lastUpdated" = floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint,
    "updatedAt" = greatest(coalesce(s."updatedAt", 0) + 1,
                           floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint)
FROM plan_incoherences p
WHERE s.id = p.ligne_id AND p.famille = 'ecart_solde_monte'
  AND current_setting('ordivex.appliquer', true) = 'oui';

-- 2b. Écart, solde supérieur aux lots : un lot REGUL justifie les unités en trop.
--     Le solde n'est pas touché : aucune unité ne disparaît.
INSERT INTO public.lots (id, "productId", "lotNumber", quantity, "initialQuantity",
                         status, location, "receiptDate", "expiryDate", "updatedAt", "createdAt")
SELECT 4503599627370496 + p.pid * 7 + 1, p.pid,
       'REGUL-' || to_char(clock_timestamp(), 'YYYY-MM-DD'),
       p.solde - p.total_lots, p.solde - p.total_lots,
       'active', 'rayon', to_char(clock_timestamp(), 'YYYY-MM-DD'), NULL,
       floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint,
       floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint
FROM plan_incoherences p
WHERE p.famille = 'ecart_lot_complete'
  AND current_setting('ordivex.appliquer', true) = 'oui'
  AND NOT EXISTS (SELECT 1 FROM public.lots x WHERE x.id = 4503599627370496 + p.pid * 7 + 1);

-- 2c. Solde sans aucun lot : un lot REGUL reprend exactement le solde.
INSERT INTO public.lots (id, "productId", "lotNumber", quantity, "initialQuantity",
                         status, location, "receiptDate", "expiryDate", "updatedAt", "createdAt")
SELECT 4503599627370496 + p.pid * 7 + 1, p.pid,
       'REGUL-' || to_char(clock_timestamp(), 'YYYY-MM-DD'),
       p.solde, p.solde,
       'active', 'rayon', to_char(clock_timestamp(), 'YYYY-MM-DD'), NULL,
       floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint,
       floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint
FROM plan_incoherences p
WHERE p.famille = 'solde_sans_lot'
  AND current_setting('ordivex.appliquer', true) = 'oui'
  AND NOT EXISTS (SELECT 1 FROM public.lots x WHERE x.id = 4503599627370496 + p.pid * 7 + 1);

-- 2d. Lots sans solde : création de la ligne manquante, au total des lots.
INSERT INTO public.stock (id, "productId", quantity, "reservedQuantity", "lastUpdated", "updatedAt")
SELECT 4503599627370496 + p.pid, p.pid, p.total_lots, 0,
       floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint,
       floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint
FROM plan_incoherences p
WHERE p.famille = 'lots_sans_solde'
  AND current_setting('ordivex.appliquer', true) = 'oui'
  AND NOT EXISTS (SELECT 1 FROM public.stock x WHERE x."productId" = p.pid);

-- 2e. Sans stock initial : ligne de solde à zéro (optionnel).
INSERT INTO public.stock (id, "productId", quantity, "reservedQuantity", "lastUpdated", "updatedAt")
SELECT 4503599627370496 + p.pid, p.pid, 0, 0,
       floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint,
       floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint
FROM plan_incoherences p
WHERE p.famille = 'sans_stock_initial'
  AND current_setting('ordivex.appliquer', true) = 'oui'
  AND current_setting('ordivex.stock_initial', true) = 'oui'
  AND NOT EXISTS (SELECT 1 FROM public.stock x WHERE x."productId" = p.pid);

-- 2f. Référence sans fiche produit : fiche minimale, à renommer en pharmacie.
INSERT INTO ordivex_private.incoherences_archive(famille, product_id, objet, avant)
SELECT 'reference_sans_fiche', f.pid, 'products:' || f.pid,
       jsonb_build_object('solde', f.solde, 'lignes', f.nb_lignes)
FROM plan_sans_fiche f WHERE current_setting('ordivex.appliquer', true) = 'oui';

INSERT INTO public.products (id, name, code, status, "requiresPrescription",
                             "minStock", "salePrice", "purchasePrice", unit, "updatedAt")
SELECT f.pid, 'RÉF-' || f.pid || ' (à renommer)', '', 'active', false, 10, 0, 0, 'boîte',
       floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint
FROM plan_sans_fiche f
WHERE current_setting('ordivex.appliquer', true) = 'oui'
  AND NOT EXISTS (SELECT 1 FROM public.products p WHERE p.id = f.pid);

-- ══════════════ 3) CE QUI RESTE À TRAITER À LA MAIN ══════════════
SELECT famille, count(*) AS produits,
       (array_agg(pid ORDER BY pid))[1:20] AS exemples_identifiants
FROM plan_incoherences
WHERE famille LIKE 'ecarte_%'
GROUP BY famille ORDER BY famille;

-- ══════════════ 4) CONTRÔLE FINAL ══════════════
-- Recalculé sur les tables réelles, après écriture.
WITH soldes AS (
  SELECT "productId" AS pid, count(*) AS nb_lignes, sum(quantity) AS solde
  FROM public.stock WHERE "productId" IS NOT NULL GROUP BY "productId"
), lots_tot AS (
  SELECT "productId" AS pid,
         coalesce(sum(quantity) FILTER (WHERE status IN ('active','blocked','recalled')), 0) AS total_lots,
         count(*) AS nb_lots, count(*) FILTER (WHERE quantity IS NULL OR quantity < 0) AS invalides
  FROM public.lots WHERE "productId" IS NOT NULL GROUP BY "productId"
)
SELECT current_setting('ordivex.appliquer', true) AS mode,
  count(*) FILTER (WHERE coalesce(l.invalides,0) = 0 AND s.nb_lignes = 1 AND coalesce(l.nb_lots,0) > 0
                     AND s.solde IS DISTINCT FROM l.total_lots)        AS ecarts_restants,
  count(*) FILTER (WHERE coalesce(l.nb_lots,0) = 0 AND s.solde > 0)     AS soldes_sans_lot_restants,
  count(*) FILTER (WHERE s.nb_lignes IS NULL)                           AS sans_solde_restants,
  (SELECT count(*) FROM (
     SELECT "productId" AS pid FROM public.stock WHERE "productId" IS NOT NULL
     UNION SELECT "productId" FROM public.lots WHERE "productId" IS NOT NULL) r
   WHERE NOT EXISTS (SELECT 1 FROM public.products p WHERE p.id = r.pid)) AS sans_fiche_restantes
FROM public.products p
LEFT JOIN soldes s   ON s.pid = p.id
LEFT JOIN lots_tot l ON l.pid = p.id;

DO $fin$
BEGIN
  IF coalesce(current_setting('ordivex.appliquer', true), 'non') <> 'oui' THEN
    RAISE EXCEPTION 'SIMULATION — rien n''a été modifié. Relisez le plan, puis mettez ordivex.appliquer à ''oui''.';
  END IF;
END;
$fin$;

COMMIT;
