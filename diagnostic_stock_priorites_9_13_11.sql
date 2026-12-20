-- OrdiveX 9.13.11 | Exécuter tout le fichier dans le SQL Editor du projet concerné.
-- Lecture seule. La première ligne donne les compteurs à partager.
-- Garder la liste des produits dans la pharmacie. Une ligne par fiche à examiner.
-- Pour un bilan seul, remplacer false par true dans le SELECT de parametres.
-- Aucun écart ne constitue une quantité à ajouter. Les prix et les ventes ne sont pas lus.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';
WITH parametres AS (
  SELECT false AS bilan_seul
), soldes AS (
  SELECT s."productId" AS pid, count(*) AS n,
    CASE WHEN count(*)=1 THEN min(s.quantity) END AS solde,
    CASE WHEN count(*)>1 THEN jsonb_agg(jsonb_build_object(
      'id',s.id::text,'quantite',s.quantity) ORDER BY s.id) END AS lignes_en_double
  FROM public.stock s
  WHERE s."productId" IS NOT NULL
  GROUP BY s."productId"
), lots AS (
  SELECT l."productId" AS pid, count(*) AS n,
    count(*) FILTER (WHERE status IN ('active','blocked','recalled')) AS nb_physiques,
    count(*) FILTER (WHERE quantity IS NULL OR quantity<0) AS invalides,
    coalesce(sum(quantity) FILTER (WHERE status IN ('active','blocked','recalled')),0) AS total,
    coalesce(sum(quantity) FILTER (WHERE status='active'
      AND coalesce(nullif(to_jsonb(l)->>'location',''),'rayon')='rayon'),0) AS rayon,
    coalesce(sum(quantity) FILTER (WHERE status='active'
      AND to_jsonb(l)->>'location'='reserve'),0) AS reserve,
    coalesce(sum(quantity) FILTER (WHERE status IN ('blocked','recalled')),0) AS bloques
  FROM public.lots l
  WHERE l."productId" IS NOT NULL
  GROUP BY l."productId"
), controle AS (
  SELECT p.id, p.code, p.name, s.solde, s.lignes_en_double,
    coalesce(l.total,0) AS total, coalesce(l.rayon,0) AS rayon,
    coalesce(l.reserve,0) AS reserve, coalesce(l.bloques,0) AS bloques,
    CASE
      WHEN s.n>1 THEN '02_DOUBLON'
      WHEN s.n IS NULL AND l.n IS NULL THEN NULL
      WHEN s.n IS NULL THEN '05_SOLDE_ABSENT'
      WHEN s.solde IS NULL OR s.solde<0 OR l.invalides>0 THEN '05_QUANTITE_INVALIDE'
      WHEN s.solde=0 AND l.total>0 THEN '01_ZERO_AVEC_LOTS'
      WHEN s.solde>0 AND coalesce(l.nb_physiques,0)=0 THEN '03_SANS_LOT_PHYSIQUE'
      WHEN s.solde<l.total THEN '04_SOLDE_INFERIEUR'
      WHEN s.solde>l.total THEN '05_SOLDE_SUPERIEUR'
    END AS motif
  FROM public.products p LEFT JOIN soldes s ON s.pid=p.id LEFT JOIN lots l ON l.pid=p.id
), bilan AS (
  SELECT jsonb_build_object(
    'zero_avec_lots',count(*) FILTER (WHERE motif='01_ZERO_AVEC_LOTS'),
    'dont_avec_rayon_actif_avant_controle_dates',count(*) FILTER (WHERE motif='01_ZERO_AVEC_LOTS' AND rayon>0),
    'dont_uniquement_bloques_ou_rappeles',count(*) FILTER (WHERE motif='01_ZERO_AVEC_LOTS' AND total=bloques),
    'doublons_produits',count(*) FILTER (WHERE motif='02_DOUBLON'),
    'positifs_sans_lot_physique',count(*) FILTER (WHERE motif='03_SANS_LOT_PHYSIQUE'),
    'positifs_inferieurs_aux_lots',count(*) FILTER (WHERE motif='04_SOLDE_INFERIEUR'),
    'unites_ecart_brut_sur_soldes_inferieurs',coalesce(sum(total-solde) FILTER (WHERE motif IN ('01_ZERO_AVEC_LOTS','04_SOLDE_INFERIEUR')),0),
    'autres_cas',count(*) FILTER (WHERE motif LIKE '05_%'),
    'soldes_sans_identifiant',(SELECT count(*) FROM public.stock WHERE "productId" IS NULL),
    'lots_sans_fiche',(SELECT count(*) FROM public.lots l WHERE NOT EXISTS (SELECT FROM public.products p WHERE p.id=l."productId")),
    'mouvements_sans_fiche',(SELECT count(*) FROM public.movements m WHERE NOT EXISTS (SELECT FROM public.products p WHERE p.id=m."productId")),
    'dont_mouvements_sans_identifiant',(SELECT count(*) FROM public.movements WHERE "productId" IS NULL)
  ) AS compteurs
  FROM controle
)
SELECT '00_BILAN' AS priorite, compteurs AS bilan_a_partager,
  NULL::text AS id_produit, NULL::text AS code, NULL::text AS produit,
  NULL::numeric AS solde, NULL::numeric AS total_lots_physiques,
  NULL::numeric AS rayon_actif_avant_controle_dates, NULL::numeric AS reserve_active,
  NULL::numeric AS bloques_ou_rappeles, NULL::numeric AS lots_moins_solde,
  NULL::jsonb AS detail_soldes_doubles
FROM bilan
UNION ALL
SELECT motif, NULL, id::text, code, name, solde, total, rayon, reserve, bloques,
  CASE WHEN motif IN ('01_ZERO_AVEC_LOTS','04_SOLDE_INFERIEUR','05_SOLDE_SUPERIEUR')
    THEN total-solde END, lignes_en_double
FROM controle CROSS JOIN parametres
WHERE motif IS NOT NULL AND NOT bilan_seul
ORDER BY 1, 11 DESC NULLS LAST, 3;
COMMIT;
