-- Étape 1 sur le seul projet de test sauvegardé. Aucune table métier modifiée.
-- L'administrateur enregistre séparément chaque identifiant vérifié sur son poste.
BEGIN;
SET LOCAL lock_timeout = '2s';
CREATE SCHEMA IF NOT EXISTS ordivex_private;
REVOKE ALL ON SCHEMA ordivex_private FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA ordivex_private TO authenticated;
CREATE TABLE IF NOT EXISTS ordivex_private.terminals (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  label text NOT NULL CHECK (btrim(label) <> ''),
  enabled boolean NOT NULL DEFAULT true,
  registered_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON ordivex_private.terminals FROM PUBLIC, anon, authenticated;
GRANT SELECT (user_id, enabled) ON ordivex_private.terminals TO authenticated;
ALTER TABLE ordivex_private.terminals ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ordivex_self ON ordivex_private.terminals;
CREATE POLICY ordivex_self ON ordivex_private.terminals FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) AND enabled);

CREATE OR REPLACE FUNCTION ordivex_private.terminal_allowed()
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $allowed$
  SELECT EXISTS (SELECT 1 FROM ordivex_private.terminals
    WHERE user_id = (SELECT auth.uid()) AND enabled);
$allowed$;
REVOKE ALL ON FUNCTION ordivex_private.terminal_allowed() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION ordivex_private.terminal_allowed() TO authenticated;

-- Le diagnostic ne révèle que l'identité de la session en cours.
CREATE OR REPLACE FUNCTION public.ordivex_terminal_status()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $status$
  SELECT pg_catalog.jsonb_build_object(
    'uid', auth.uid(), 'allowed', ordivex_private.terminal_allowed(),
    'enforced', EXISTS (SELECT 1 FROM pg_catalog.pg_policy
      WHERE polrelid = 'public.products'::regclass AND polname = 'ordivex_terminal' AND NOT polpermissive)
  );
$status$;
REVOKE ALL ON FUNCTION public.ordivex_terminal_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ordivex_terminal_status() TO authenticated;
COMMIT;
