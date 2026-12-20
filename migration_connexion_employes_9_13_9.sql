-- OrdiveX 9.13.9 — À exécuter une fois par pharmacie déjà activée en 9.13.8.
-- Les comptes existants et les postes autorisés sont conservés. Aucun mot
-- de passe ni code PIN ne doit être copié dans ce script ou son résultat.
BEGIN;
SET LOCAL lock_timeout = '2s';
DO $check_employee$
BEGIN
  IF to_regprocedure('public.ordivex_stock_apply(jsonb)') IS NULL
     OR to_regclass('ordivex_private.terminals') IS NULL THEN
    RAISE EXCEPTION 'Activer le stock 9.13.8 avant la connexion des employés';
  END IF;
  IF EXISTS (
    SELECT FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind IN ('r','p')
    AND (c.relname IN ('app_users','settings','products','stock','lots','movements')
         OR has_table_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE,DELETE'))
    AND (NOT c.relrowsecurity OR NOT EXISTS (
      SELECT FROM pg_policy p WHERE p.polrelid=c.oid AND NOT p.polpermissive
        AND p.polname='ordivex_terminal' AND p.polcmd='*' AND 'authenticated'::regrole=ANY(p.polroles)))
  ) THEN RAISE EXCEPTION 'Contrôle des postes incomplet. Connexion des employés suspendue.'; END IF;
END;
$check_employee$;

CREATE TABLE IF NOT EXISTS ordivex_private.employee_sessions (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  account_id bigint NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  login_id uuid NOT NULL DEFAULT gen_random_uuid(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS ordivex_employee_accounts ON ordivex_private.employee_sessions(account_id);
CREATE TABLE IF NOT EXISTS ordivex_private.login_limits (
  bucket text PRIMARY KEY,
  since timestamptz NOT NULL,
  attempts integer NOT NULL
);
ALTER TABLE ordivex_private.employee_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE ordivex_private.login_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ordivex_private.employee_sessions,ordivex_private.login_limits FROM PUBLIC,anon,authenticated;

-- Les fonctions privées vérifient exclusivement la session Supabase appelante.
-- Aucun appelant ne fournit l'UUID à autoriser. Un poste révoqué reste refusé.
CREATE OR REPLACE FUNCTION ordivex_private.employee_context()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $ctx$
  SELECT jsonb_build_object('id',a.id,'role',a.role)
  FROM ordivex_private.employee_sessions s JOIN public.app_users a ON a.id=s.account_id
  WHERE s.user_id=(SELECT auth.uid()) AND s.expires_at>statement_timestamp()
    AND a.active IS TRUE AND NOT EXISTS (
      SELECT FROM ordivex_private.terminals t WHERE t.user_id=s.user_id);
$ctx$;
REVOKE ALL ON FUNCTION ordivex_private.employee_context() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ordivex_private.employee_context() TO authenticated;

CREATE OR REPLACE FUNCTION ordivex_private.terminal_allowed()
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $allowed$
  SELECT EXISTS (SELECT FROM ordivex_private.terminals WHERE user_id=(SELECT auth.uid()) AND enabled)
    OR (SELECT ordivex_private.employee_context()) IS NOT NULL;
$allowed$;

CREATE OR REPLACE FUNCTION public.ordivex_terminal_status()
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $status$
  SELECT jsonb_build_object(
    'uid',auth.uid(),'allowed',ordivex_private.terminal_allowed(),
    'enforced',EXISTS(SELECT FROM pg_catalog.pg_policy WHERE polrelid='public.products'::regclass
      AND polname='ordivex_terminal' AND NOT polpermissive),
    'employeeLogin',true,
    'registered',EXISTS(SELECT FROM ordivex_private.terminals WHERE user_id=(SELECT auth.uid()) AND enabled),
    'employeeId',ordivex_private.employee_context()->'id');
$status$;
REVOKE ALL ON FUNCTION public.ordivex_terminal_status() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ordivex_terminal_status() TO authenticated;

-- Un employé ordinaire ne peut ni télécharger les autres comptes ni se
-- promouvoir administrateur. Conserver les filtres métier déjà en place.
CREATE OR REPLACE FUNCTION ordivex_private.account_admin()
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $manager$
  SELECT EXISTS(SELECT FROM ordivex_private.terminals WHERE user_id=(SELECT auth.uid()) AND enabled)
    OR coalesce((SELECT ordivex_private.employee_context())->>'role'='admin',false);
$manager$;
REVOKE ALL ON FUNCTION ordivex_private.account_admin() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ordivex_private.account_admin() TO authenticated;
DROP POLICY IF EXISTS ordivex_employee_read ON public.app_users;
CREATE POLICY ordivex_employee_read ON public.app_users AS RESTRICTIVE FOR SELECT TO authenticated
  USING ((SELECT ordivex_private.account_admin()) OR id=((SELECT ordivex_private.employee_context())->>'id')::bigint);
DROP POLICY IF EXISTS ordivex_employee_insert ON public.app_users;
CREATE POLICY ordivex_employee_insert ON public.app_users AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK ((SELECT ordivex_private.account_admin()));
DROP POLICY IF EXISTS ordivex_employee_update ON public.app_users;
CREATE POLICY ordivex_employee_update ON public.app_users AS RESTRICTIVE FOR UPDATE TO authenticated
  USING ((SELECT ordivex_private.account_admin())) WITH CHECK ((SELECT ordivex_private.account_admin()));
DROP POLICY IF EXISTS ordivex_employee_delete ON public.app_users;
CREATE POLICY ordivex_employee_delete ON public.app_users AS RESTRICTIVE FOR DELETE TO authenticated
  USING ((SELECT ordivex_private.account_admin()));

-- Ne pas divulguer les codes des collègues lors de la synchronisation.
DROP POLICY IF EXISTS ordivex_employee_settings ON public.settings;
CREATE POLICY ordivex_employee_settings ON public.settings AS RESTRICTIVE FOR ALL TO authenticated
  USING ((SELECT ordivex_private.account_admin()) OR
    (NOT starts_with(key,'pin_user_') AND NOT starts_with(key,'user_permissions_')) OR
    key IN ('pin_user_'||((SELECT ordivex_private.employee_context())->>'id'),
            'user_permissions_'||((SELECT ordivex_private.employee_context())->>'id')))
  WITH CHECK ((SELECT ordivex_private.account_admin()) OR
    (NOT starts_with(key,'pin_user_') AND NOT starts_with(key,'user_permissions_')) OR
    key='pin_user_'||((SELECT ordivex_private.employee_context())->>'id'));

CREATE OR REPLACE FUNCTION ordivex_private.end_employee_sessions()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $revoke$
BEGIN
  DELETE FROM ordivex_private.employee_sessions WHERE account_id=OLD.id;
  RETURN NEW;
END;
$revoke$;
REVOKE ALL ON FUNCTION ordivex_private.end_employee_sessions() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS ordivex_employee_changed ON public.app_users;
CREATE TRIGGER ordivex_employee_changed AFTER UPDATE OF active,username,password,role ON public.app_users
  FOR EACH ROW WHEN (OLD.active IS DISTINCT FROM NEW.active OR OLD.username IS DISTINCT FROM NEW.username
    OR OLD.password IS DISTINCT FROM NEW.password OR OLD.role IS DISTINCT FROM NEW.role)
  EXECUTE FUNCTION ordivex_private.end_employee_sessions();

-- Les refus sont retournés sans exception pour conserver les compteurs.
-- Un seul compteur par session et par compte réel, y compris en cas de concurrence.
CREATE OR REPLACE FUNCTION ordivex_private.login_attempt(k text, max_attempts integer)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $limit$
DECLARE n integer;
BEGIN
  INSERT INTO ordivex_private.login_limits AS l(bucket,since,attempts)
    VALUES (k,statement_timestamp(),1) ON CONFLICT(bucket) DO UPDATE SET
    attempts=CASE WHEN l.since<=statement_timestamp()-interval '5 minutes' THEN 1 ELSE least(l.attempts+1,max_attempts+1) END,
    since=CASE WHEN l.since<=statement_timestamp()-interval '5 minutes' THEN statement_timestamp() ELSE l.since END
    RETURNING attempts INTO n;
  RETURN n<=max_attempts;
END;
$limit$;
REVOKE ALL ON FUNCTION ordivex_private.login_attempt(text,integer) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION ordivex_private.login_employee(p_username text,p_password text,p_pin text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $login$
DECLARE
  caller uuid:=auth.uid();
  account public.app_users%ROWTYPE;
  required_pin text;
  principal text:=lower(btrim(p_username));
  account_bucket text;
  ticket uuid;
  denied constant jsonb:='{"status":"denied"}'::jsonb;
  limited constant jsonb:='{"status":"limited"}'::jsonb;
BEGIN
  IF caller IS NULL OR coalesce(principal,'')='' OR coalesce(btrim(p_password),'')=''
    OR length(principal)>256 OR length(p_password)>1024 OR length(p_pin)>64
    OR EXISTS(SELECT FROM ordivex_private.terminals WHERE user_id=caller)
    THEN RETURN denied; END IF;
  IF NOT ordivex_private.login_attempt('s:'||caller,20) THEN RETURN limited; END IF;
  BEGIN
    SELECT * INTO STRICT account FROM public.app_users WHERE lower(btrim(username))=principal FOR SHARE;
  EXCEPTION WHEN no_data_found OR too_many_rows THEN RETURN denied;
  END;
  account_bucket:='a:'||account.id;
  IF NOT ordivex_private.login_attempt(account_bucket,12) THEN RETURN limited; END IF;
  IF account.active IS NOT TRUE OR coalesce(btrim(account.role),'')=''
     OR btrim(account.password::text) IS DISTINCT FROM btrim(p_password) THEN RETURN denied; END IF;
  SELECT s.value::text INTO required_pin FROM public.settings s WHERE s.key='pin_user_'||account.id;
  IF coalesce(required_pin,'') NOT IN ('','0000') THEN
    IF coalesce(p_pin,'')='' THEN RETURN '{"status":"pin_required"}'::jsonb; END IF;
    IF p_pin IS DISTINCT FROM required_pin THEN RETURN denied; END IF;
  END IF;
  DELETE FROM ordivex_private.login_limits WHERE bucket IN ('s:'||caller,account_bucket);
  INSERT INTO ordivex_private.employee_sessions(user_id,account_id,expires_at)
    VALUES(caller,account.id,statement_timestamp()+interval '24 hours')
    ON CONFLICT(user_id) DO UPDATE SET account_id=excluded.account_id,
      expires_at=excluded.expires_at,login_id=gen_random_uuid()
    RETURNING login_id INTO ticket;
  RETURN jsonb_build_object('status','ok','loginId',ticket,'pinVerified',coalesce(required_pin,'') NOT IN ('','0000'),
    'permissions',(SELECT value FROM public.settings WHERE key='user_permissions_'||account.id),
    'account',jsonb_build_object('id',account.id,'username',account.username,'role',account.role,
      'active',true,'name',account.name,'updatedAt',account."updatedAt"));
END;
$login$;
REVOKE ALL ON FUNCTION ordivex_private.login_employee(text,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ordivex_private.login_employee(text,text,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.ordivex_employee_login(p_username text,p_password text,p_pin text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path='' AS $entry$
  SELECT ordivex_private.login_employee(p_username,p_password,p_pin);
$entry$;
REVOKE ALL ON FUNCTION public.ordivex_employee_login(text,text,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ordivex_employee_login(text,text,text) TO authenticated;

CREATE OR REPLACE FUNCTION ordivex_private.logout_employee(p_login_id uuid)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path='' AS $leave$
  WITH revoked AS (DELETE FROM ordivex_private.employee_sessions
    WHERE user_id=(SELECT auth.uid()) AND login_id=p_login_id RETURNING 1)
  SELECT EXISTS(SELECT FROM revoked);
$leave$;
REVOKE ALL ON FUNCTION ordivex_private.logout_employee(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION ordivex_private.logout_employee(uuid) TO authenticated;
CREATE OR REPLACE FUNCTION public.ordivex_employee_logout(p_login_id uuid)
RETURNS boolean LANGUAGE sql SECURITY INVOKER SET search_path='' AS $exit$
  SELECT ordivex_private.logout_employee(p_login_id);
$exit$;
REVOKE ALL ON FUNCTION public.ordivex_employee_logout(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.ordivex_employee_logout(uuid) TO authenticated;
NOTIFY pgrst, 'reload schema';
SELECT true AS connexion_employes_installee, count(*) FILTER(WHERE active IS TRUE) AS comptes_actifs
FROM public.app_users;
COMMIT;
