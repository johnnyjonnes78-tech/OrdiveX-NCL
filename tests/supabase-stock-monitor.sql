-- Contrôles agrégés du pilote après la migration. Aucune donnée de patient.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';
WITH lots AS (
  SELECT "productId", coalesce(sum(quantity) FILTER (WHERE status IN ('active','blocked','recalled')),0) AS qty
  FROM public.lots GROUP BY "productId"
), balances AS (
  SELECT count(*) FILTER (WHERE s.quantity IS NOT NULL AND l.qty IS NOT NULL AND s.quantity <> l.qty) AS ecarts,
         count(*) FILTER (WHERE s.quantity = 0 AND l.qty > 0) AS ruptures_avec_lots,
         count(*) FILTER (WHERE s.id IS NULL AND l.qty > 0) AS lots_sans_stock,
         count(*) FILTER (WHERE s.quantity > 0 AND l.qty IS NULL) AS stocks_sans_lots,
         count(*) FILTER (WHERE s.quantity < 0 OR (s.id IS NOT NULL AND s.quantity IS NULL)) AS invalides,
         count(*) FILTER (WHERE s."lastMovementId" IS NOT NULL AND
           (m.id IS NULL OR s.quantity IS DISTINCT FROM m."stockAfter" OR m."productId" IS DISTINCT FROM s."productId")) AS derniers_mouvements_invalides
  FROM public.stock s FULL JOIN lots l ON s."productId" = l."productId"
  LEFT JOIN public.movements m ON m.id = s."lastMovementId"
), history AS (
  SELECT count(*) FILTER (WHERE m."stockBefore" IS NOT NULL AND
    (m."stockBefore" + m.quantity IS DISTINCT FROM m."stockAfter" OR
     (m."previousMovementId" IS NOT NULL AND (p.id IS NULL OR p."productId" IS DISTINCT FROM m."productId"
      OR p."stockAfter" IS DISTINCT FROM m."stockBefore")))) AS chaines_invalides
  FROM public.movements m LEFT JOIN public.movements p ON p.id = m."previousMovementId"
), receipts AS (
  SELECT count(*) AS operations, max(committed_at) AS derniere_operation
  FROM ordivex_private.stock_operations
), unlinked AS (
  SELECT count(*) AS stocks_sans_produit, coalesce(sum(s.quantity),0) AS unites_sans_produit
  FROM public.stock s LEFT JOIN public.products p ON p.id = s."productId" WHERE p.id IS NULL
), orphans AS (
  SELECT
    (SELECT count(*) FROM public.lots l LEFT JOIN public.products p ON p.id=l."productId" WHERE p.id IS NULL) AS lots_sans_produit,
    (SELECT count(*) FROM public.movements m LEFT JOIN public.products p ON p.id=m."productId" WHERE p.id IS NULL) AS mouvements_sans_produit
)
SELECT now() AS controle, balances.*, history.*, receipts.*, unlinked.*, orphans.*
FROM balances CROSS JOIN history CROSS JOIN receipts CROSS JOIN unlinked CROSS JOIN orphans;
COMMIT;
