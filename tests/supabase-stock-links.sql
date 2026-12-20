-- Contrôle avant migration dans le SQL Editor du projet de test.
-- Résultats limités à des identifiants techniques, des compteurs et des quantités.
-- Aucune correspondance n'est déduite de l'ordre ou de la proximité des identifiants.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';

WITH sources(id, fiches, stocks, unites, lots, unites_lots, mouvements) AS (
  SELECT id, 1, 0, 0, 0, 0, 0 FROM public.products
  UNION ALL SELECT "productId", 0, 1, quantity, 0, 0, 0 FROM public.stock
  UNION ALL SELECT "productId", 0, 0, 0, 1,
    CASE WHEN status IN ('active','blocked','recalled') THEN quantity ELSE 0 END, 0 FROM public.lots
  UNION ALL SELECT "productId", 0, 0, 0, 0, 0, 1 FROM public.movements
), totaux AS (
  SELECT id, sum(fiches) AS fiches, sum(stocks) AS stocks, sum(unites) AS unites,
    sum(lots) AS lots, sum(unites_lots) AS unites_lots, sum(mouvements) AS mouvements,
    bool_or(stocks=1 AND (unites IS NULL OR unites<0)) AS invalide
  FROM sources GROUP BY id
), rapprochement AS (
  SELECT *,
    CASE
      WHEN fiches=0 THEN 'ID_SANS_FICHE'
      WHEN stocks=0 THEN 'FICHE_SANS_STOCK'
      WHEN stocks>1 THEN 'STOCK_MULTIPLE'
      WHEN invalide THEN 'SOLDE_INVALIDE'
      WHEN lots>0 AND unites IS DISTINCT FROM unites_lots THEN 'ECART_LOTS'
      WHEN unites=0 THEN 'SOLDE_NUL'
      WHEN lots=0 THEN 'SOLDE_SANS_LOT'
      ELSE 'SOLDE_POSITIF'
    END AS situation
  FROM totaux
)
SELECT situation, count(*) AS identifiants, sum(stocks) AS stocks, sum(unites) AS unites,
       sum(lots) AS lots, sum(unites_lots) AS unites_lots, sum(mouvements) AS mouvements,
       min(id) AS premier_identifiant, max(id) AS dernier_identifiant
FROM rapprochement GROUP BY situation ORDER BY situation;

-- Détail des stocks sans fiche pour rapprochement avec un ancien export vérifié.
SELECT s."productId" AS identifiant_absent, s.id AS ligne_de_stock, s.quantity AS unites,
       s."updatedAt" AS mise_a_jour
FROM public.stock s LEFT JOIN public.products p ON p.id=s."productId"
WHERE p.id IS NULL ORDER BY s."productId",s.id;
COMMIT;
