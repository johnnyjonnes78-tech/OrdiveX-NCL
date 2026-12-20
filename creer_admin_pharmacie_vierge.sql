-- ═══════════════════════════════════════════════════════════════════════════════
-- OrdiveX — Création d'un compte Administrateur pour une pharmacie vierge
--
-- À exécuter dans Supabase → SQL Editor, APRÈS avoir exécuté
-- supabase_installation_complete_nouvelle_pharmacie.sql (ou supabase_schema.sql)
-- sur un projet Supabase tout neuf, vide.
--
-- Pourquoi par SQL plutôt que par l'onboarding de l'app : ce compte est créé
-- directement côté cloud. Le premier poste qui se connecte (une fois
-- supabase_url/supabase_key renseignés dans Paramètres → Synchronisation, ou
-- saisis à l'écran d'onboarding) le récupérera via sa resynchronisation
-- initiale (pullFromSupabase), exactement comme n'importe quelle donnée
-- existante d'une pharmacie déjà en place.
--
-- ⚠️ Le mot de passe est stocké EN CLAIR, volontairement — c'est exactement
-- le même mécanisme que l'app elle-même (js/auth.js, comparaison directe en
-- texte brut, pas de hash). Change ce mot de passe dès la première connexion.
-- ═══════════════════════════════════════════════════════════════════════════════

INSERT INTO "app_users" (
  id, name, email, username, password, role, active,
  shift, "termsAccepted", "termsAcceptedAt", "updatedAt"
) VALUES (
  (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::BIGINT,  -- id unique (ms depuis epoch, meme ordre de grandeur que les ids generes par l'app)
  'Administrateur',                                         -- name : a personnaliser
  NULL,                                                      -- email : optionnel
  'admin',                                                   -- username : a personnaliser si besoin
  'ChangeMoi123!',                                            -- password : EN CLAIR — a changer immediatement apres la 1ere connexion
  'admin',                                                   -- role : donne tous les droits (Auth.can() retourne toujours true pour 'admin')
  true,                                                      -- active
  NULL,                                                      -- shift
  true,                                                      -- termsAccepted (evite le re-prompt des CGU a la 1ere connexion)
  (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::BIGINT,    -- termsAcceptedAt
  (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::BIGINT     -- updatedAt
)
ON CONFLICT (username) DO UPDATE SET
  password = EXCLUDED.password,
  role = EXCLUDED.role,
  active = EXCLUDED.active,
  "updatedAt" = EXCLUDED."updatedAt";

-- ───────────────────────────────────────────────────────────────
-- Optionnel mais recommandé : marquer l'onboarding comme terminé et poser
-- l'identité minimale de la pharmacie, pour qu'un poste qui se connecte pour
-- la toute premiere fois tombe directement sur l'ecran de connexion plutot
-- que sur l'assistant d'installation.
-- ───────────────────────────────────────────────────────────────
INSERT INTO settings (key, value, "updatedAt") VALUES
  ('onboarding_done',   'true',                (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::BIGINT),
  ('pharmacy_name',     'Nom de la Pharmacie',  (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::BIGINT),
  ('pharmacy_address',  '',                     (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::BIGINT),
  ('pharmacy_phone',    '',                     (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::BIGINT),
  ('currency',          'GNF',                  (EXTRACT(EPOCH FROM clock_timestamp()) * 1000)::BIGINT)
ON CONFLICT (key) DO NOTHING;  -- ne touche jamais des reglages deja existants

-- ───────────────────────────────────────────────────────────────
-- Vérification
-- ───────────────────────────────────────────────────────────────
SELECT id, name, username, role, active FROM "app_users" WHERE username = 'admin';
