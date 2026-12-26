-- OrdiveX 9.13.17 — Colonnes manquantes de la table cashRegister
-- À exécuter UNE FOIS sur CHAQUE pharmacie déjà en service.
-- Les nouvelles pharmacies n'en ont pas besoin : ces colonnes sont désormais
-- créées par supabase_installation_complete_nouvelle_pharmacie.sql.
--
-- Contexte vérifié dans le code applicatif : la Caisse, le module RH, le POS,
-- les Dossiers Patients et les Assurances écrivent tous ces quatre champs à
-- chaque mouvement de caisse, alors qu'aucune colonne ne les accueille côté
-- serveur. La synchronisation les supprimait donc silencieusement : une sortie
-- de caisse arrivait sur les autres postes sans sa catégorie, sans son libellé
-- et sans l'employé concerné.
--
-- Aucune donnée n'est modifiée ni supprimée : uniquement des ajouts de
-- colonnes, idempotents (IF NOT EXISTS). Ré-exécutable sans danger.
--
-- APRÈS exécution, sur chaque poste de cette pharmacie :
--   Paramètres → Cloud & Sync → « Réparer l'envoi Cloud »
-- (vide le cache des colonnes refusées et remarque les enregistrements
-- existants comme à renvoyer ; sans cela, seuls les futurs mouvements
-- bénéficient des nouvelles colonnes).

BEGIN;
SET LOCAL search_path = public, pg_temp;
SET LOCAL lock_timeout = '2s';

DO $verification$
BEGIN
  IF to_regclass('public."cashRegister"') IS NULL THEN
    RAISE EXCEPTION 'Table cashRegister absente. Vérifier le projet sélectionné.';
  END IF;
END;
$verification$;

-- Catégorisation d'un mouvement manuel (Caisse, RH) : 'category' existait
-- déjà, les trois autres manquaient.
ALTER TABLE "cashRegister" ADD COLUMN IF NOT EXISTS category TEXT;
ALTER TABLE "cashRegister" ADD COLUMN IF NOT EXISTS "subCategory" TEXT;

-- Libellé libre du mouvement, distinct de 'reason' et de 'note'.
ALTER TABLE "cashRegister" ADD COLUMN IF NOT EXISTS description TEXT;

-- Employé concerné par une avance ou un salaire (module RH).
ALTER TABLE "cashRegister" ADD COLUMN IF NOT EXISTS "employeeId" BIGINT;

-- Horodatage de création. Le client envoie une date ISO, convertie en
-- millisecondes avant l'envoi (voir js/db.js) : BIGINT est le bon type.
ALTER TABLE "cashRegister" ADD COLUMN IF NOT EXISTS "createdAt" BIGINT;

NOTIFY pgrst, 'reload schema';

-- Vérification : les cinq colonnes doivent être présentes.
SELECT column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'cashRegister'
  AND column_name IN ('category', 'subCategory', 'description', 'employeeId', 'createdAt', 'updatedAt')
ORDER BY column_name;

COMMIT;
