-- OrdiveX — Résoudre les doublons de lignes de stock.
--
-- À exécuter après diagnostic_doublons_stock_detail.sql, quand celui-ci
-- annonce des cas « tranchable_par_identifiant » ou « tranchable_par_les_lots ».
--
-- ══════════════════════════════════════════════════════════════════════════
--  PAR DÉFAUT CE SCRIPT NE MODIFIE RIEN : il affiche le plan et s'annule.
--  Pour appliquer réellement, remplacer 'non' par 'oui' dans le SET ci-dessous
--  APRÈS avoir lu le plan affiché par la simulation.
-- ══════════════════════════════════════════════════════════════════════════
--
-- RÈGLE APPLIQUÉE, par produit en doublon :
--   1. S'il existe une ligne portant l'identifiant déterministe de
--      l'application (2^52 + productId), elle est conservée.
--   2. Sinon, la ligne dont la quantité égale le total des lots physiques
--      est conservée. Ce n'est pas un choix arbitraire : ordivex_stock_apply
--      refuse toute opération où le solde diffère de la somme des lots
--      (« Écart stock et lots »). Seule cette valeur permet au produit de
--      se synchroniser à nouveau.
--   3. Les autres lignes du même produit sont ARCHIVÉES puis supprimées.
--
-- Les quantités ne s'additionnent JAMAIS : une seule ligne décrit le stock,
-- l'autre est un reliquat d'une ancienne numérotation.
--
-- RIEN N'EST PERDU : chaque ligne supprimée est copiée intégralement dans
-- ordivex_private.stock_doublons_archive (contenu complet + date + motif).
--
-- CAS REFUSÉS (laissés intacts, listés à la fin) : plus d'une ligne
-- conservable, aucune ligne conservable, ou un total de lots à zéro alors
-- qu'une ligne porte une quantité — ces derniers exigent un comptage.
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
REVOKE ALL ON ordivex_private.stock_doublons_archive FROM PUBLIC, anon, authenticated;

-- Plan de résolution, recalculé ici sous verrou (ne jamais se fier à un
-- diagnostic lancé plus tôt : les caisses écrivent en continu).
CREATE TEMPORARY TABLE plan_doublons ON COMMIT DROP AS
WITH doublons AS (
  SELECT "productId" AS pid
  FROM public.stock WHERE "productId" IS NOT NULL
  GROUP BY "productId" HAVING count(*) > 1
), totaux AS (
  SELECT d.pid,
    (SELECT coalesce(sum(l.quantity) FILTER (WHERE l.status IN ('active','blocked','recalled')), 0)
       FROM public.lots l WHERE l."productId" = d.pid) AS total_lots,
    (SELECT count(*) FROM public.lots l WHERE l."productId" = d.pid) AS nb_lots
  FROM doublons d
), lignes AS (
  SELECT s.id, s."productId" AS pid, s.quantity, t.total_lots, t.nb_lots,
         (s.id = 4503599627370496 + s."productId") AS ligne_courante,
         (s.quantity IS NOT DISTINCT FROM t.total_lots) AS egale_aux_lots
  FROM public.stock s JOIN totaux t ON t.pid = s."productId"
), candidats AS (
  SELECT pid, total_lots, nb_lots,
         count(*) AS nb_lignes,
         count(*) FILTER (WHERE ligne_courante) AS nb_courantes,
         count(*) FILTER (WHERE egale_aux_lots)  AS nb_egales,
         max(quantity) FILTER (WHERE NOT egale_aux_lots) AS plus_grande_a_supprimer
  FROM lignes GROUP BY pid, total_lots, nb_lots
)
SELECT c.pid, c.total_lots, c.nb_lignes,
  CASE
    WHEN c.nb_courantes = 1 THEN (SELECT id FROM lignes WHERE pid = c.pid AND ligne_courante)
    WHEN c.nb_courantes = 0 AND c.nb_lots > 0 AND c.nb_egales = 1
      THEN (SELECT id FROM lignes WHERE pid = c.pid AND egale_aux_lots)
  END AS ligne_gardee,
  CASE
    WHEN c.nb_courantes = 1 THEN 'identifiant courant de l''application'
    WHEN c.nb_courantes = 0 AND c.nb_lots > 0 AND c.nb_egales = 1 THEN 'quantite egale au total des lots'
  END AS motif,
  -- Refus : rien ne tranche, plusieurs lignes courantes, ou des unites
  -- seraient perdues alors qu'aucun lot ne les justifie.
  CASE
    WHEN c.nb_courantes > 1 THEN 'REFUSE — plusieurs lignes portent l''identifiant courant'
    WHEN c.nb_courantes = 0 AND (c.nb_lots = 0 OR c.nb_egales <> 1)
      THEN 'REFUSE — aucun critere ne tranche, comptage physique requis'
    WHEN c.nb_courantes = 0 AND c.total_lots = 0 AND coalesce(c.plus_grande_a_supprimer, 0) > 0
      THEN 'REFUSE — lots a zero mais une ligne porte des unites, comptage requis'
    ELSE NULL
  END AS refus
FROM candidats c;

-- 1) Plan : ce qui sera conservé et ce qui sera archivé puis supprimé.
SELECT p.pid AS identifiant_produit,
  coalesce(pr.name, '(fiche absente)') AS medicament,
  p.total_lots AS total_des_lots,
  p.ligne_gardee AS ligne_conservee,
  (SELECT quantity FROM public.stock WHERE id = p.ligne_gardee) AS quantite_conservee,
  p.motif,
  (SELECT jsonb_agg(jsonb_build_object('id', s.id, 'quantite', s.quantity) ORDER BY s.id)
     FROM public.stock s WHERE s."productId" = p.pid AND s.id IS DISTINCT FROM p.ligne_gardee) AS lignes_supprimees,
  coalesce(p.refus, 'A APPLIQUER') AS etat
FROM plan_doublons p
LEFT JOIN public.products pr ON pr.id = p.pid
ORDER BY (p.refus IS NOT NULL), p.pid;

-- 2) Archivage puis suppression — uniquement si ordivex.appliquer = 'oui'.
WITH a_traiter AS (
  SELECT pid, ligne_gardee, motif FROM plan_doublons
  WHERE refus IS NULL AND ligne_gardee IS NOT NULL
    AND current_setting('ordivex.appliquer', true) = 'oui'
), archivees AS (
  INSERT INTO ordivex_private.stock_doublons_archive(product_id, ligne_gardee, motif, ligne)
  SELECT t.pid, t.ligne_gardee, t.motif, to_jsonb(s)
  FROM a_traiter t JOIN public.stock s
    ON s."productId" = t.pid AND s.id IS DISTINCT FROM t.ligne_gardee
  RETURNING product_id, (ligne->>'id')::bigint AS id_supprime
)
DELETE FROM public.stock s
USING archivees a
WHERE s.id = a.id_supprime AND s."productId" = a.product_id;

-- 3) Contrôle final.
SELECT
  current_setting('ordivex.appliquer', true) AS mode,
  (SELECT count(*) FROM plan_doublons WHERE refus IS NULL) AS cas_traitables,
  (SELECT count(*) FROM plan_doublons WHERE refus IS NOT NULL) AS cas_refuses,
  (SELECT count(*) FROM (SELECT "productId" FROM public.stock WHERE "productId" IS NOT NULL
     GROUP BY "productId" HAVING count(*) > 1) r) AS doublons_restants,
  (SELECT count(*) FROM ordivex_private.stock_doublons_archive) AS lignes_archivees;

-- Simulation : tout est annulé. Mettre 'oui' plus haut pour appliquer.
DO $fin$
BEGIN
  IF coalesce(current_setting('ordivex.appliquer', true), 'non') <> 'oui' THEN
    RAISE EXCEPTION 'SIMULATION — rien n''a ete modifie. Relisez le plan ci-dessus, puis remplacez ordivex.appliquer par ''oui'' pour appliquer.';
  END IF;
END;
$fin$;

COMMIT;
