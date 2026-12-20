// Identification temporaire d'un poste 9.13.7 avant activation, projet de test uniquement.
// Le nom provisoire est comparé côté serveur. Aucune lecture des jetons ou du stockage du navigateur.
// Ce module ne se connecte à aucun serveur. Contrôler la cible et retirer le dispositif après usage.
'use strict';
const {randomBytes, createHash} = require('node:crypto');
const assert=require('node:assert/strict');
const challenge=()=> 'NCL-'+randomBytes(8).toString('hex').toUpperCase().match(/.{4}/g).join('-');
const hashed=code=>createHash('sha256').update(code).digest('hex');

function statements(code) {
  assert.match(code,/^NCL-[0-9A-F]{4}(-[0-9A-F]{4}){3}$/);
  const digest=hashed(code);
  const name='verify_'+digest.slice(0,16);
  const schema='ordivex_private';
  const relation=schema+'.'+name;
  const trigger='capture_'+name;
  const setup=`
    SET LOCAL lock_timeout='2s';
    DO $guard$
    BEGIN
      IF (public.ordivex_terminal_status()->>'enforced')::boolean OR
         EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.settings'::regclass
                 AND starts_with(tgname,'capture_verify_')) THEN
        RAISE EXCEPTION 'Verification deja active ou acces restreints';
      END IF;
    END $guard$;
    CREATE TABLE ${relation} (
      user_id uuid NOT NULL,
      device text NOT NULL CHECK (device ~ '^DEV_[A-Z0-9]{1,8}$'),
      seen timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY(user_id,device)
    );
    REVOKE ALL ON ${relation} FROM PUBLIC,anon,authenticated;
    ALTER TABLE ${relation} ENABLE ROW LEVEL SECURITY;
    GRANT INSERT (user_id,device) ON ${relation} TO authenticated;
    CREATE POLICY own_probe ON ${relation} FOR INSERT TO authenticated
      WITH CHECK (pg_trigger_depth()=1 AND user_id=(SELECT auth.uid()));
    CREATE FUNCTION ${relation}_check() RETURNS trigger
    LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $check$
    DECLARE marker text;
    BEGIN
      IF current_user <> 'authenticated' OR auth.uid() IS NULL
         OR clock_timestamp() >= tg_argv[0]::timestamptz THEN RETURN NEW; END IF;
      marker:=upper(btrim(new.value::jsonb->>'name'));
      IF encode(sha256(convert_to(marker,'UTF8')),'hex') IS DISTINCT FROM '${digest}'
        THEN RETURN NEW; END IF;
      INSERT INTO ${relation}(user_id,device)
        VALUES(auth.uid(),substr(new.key,15)) ON CONFLICT DO NOTHING;
      -- Le nom provisoire ne remplace jamais le nom du poste sur le serveur.
      RETURN NULL;
    EXCEPTION WHEN OTHERS THEN
      -- Aucune erreur du diagnostic ne doit empêcher une écriture habituelle.
      RETURN NEW;
    END $check$;
    REVOKE ALL ON FUNCTION ${relation}_check() FROM PUBLIC,anon,authenticated;
    DO $install$
    BEGIN
      EXECUTE format($ddl$CREATE TRIGGER ${trigger} BEFORE INSERT OR UPDATE OF value ON public.settings
        FOR EACH ROW WHEN (NEW.key ~ '^device_status_DEV_[A-Z0-9]{1,8}$'
          AND NEW.value::text ILIKE '%%NCL-%%')
        EXECUTE FUNCTION ${relation}_check(%L)$ddl$,clock_timestamp()+interval '15 minutes');
    END $install$;`;
  const status=`SELECT count(*) AS candidats, count(DISTINCT user_id) AS sessions_distinctes,
    count(*) FILTER (WHERE seen>now()-interval '15 minutes') AS recents
    FROM ${relation};`;
  const cleanup=`SET LOCAL lock_timeout='2s';
    DROP TRIGGER IF EXISTS ${trigger} ON public.settings;
    DROP FUNCTION IF EXISTS ${relation}_check();
    DROP TABLE IF EXISTS ${relation};`;
  // Le responsable du projet exécute cette étape séparément après confirmation
  // physique du navigateur. Une observation ambiguë ou périmée reste sans effet.
  function approval(suffix) {
    assert.match(suffix,/^[A-Z0-9]{4}$/);
    return `SET LOCAL lock_timeout='2s';
    DO $approve$
    DECLARE candidate ${relation}%ROWTYPE;
    BEGIN
      SELECT * INTO STRICT candidate FROM ${relation};
      IF candidate.seen<clock_timestamp()-interval '15 minutes'
        OR right(candidate.device,4)<>'${suffix}'
        OR NOT EXISTS (SELECT 1 FROM auth.sessions s WHERE s.user_id=candidate.user_id
          AND (s.not_after IS NULL OR s.not_after>clock_timestamp()))
        OR EXISTS (SELECT FROM ordivex_private.terminals WHERE label='QA-9.13.8')
        OR (public.ordivex_terminal_status()->>'enforced')::boolean
      THEN RAISE EXCEPTION 'Poste non confirme'; END IF;
      INSERT INTO ordivex_private.terminals(user_id,label) VALUES (candidate.user_id,'QA-9.13.8');
    END $approve$;`;
  }
  return {setup,status,cleanup,approval,trigger,relation};
}

function testPairing(run,admin,other) {
  const code=challenge();
  const {setup,cleanup,approval,relation}=statements(code);
  const insert=(name,device='DEV_TEST')=>"INSERT INTO public.settings(key,value) VALUES('device_status_"+device+
    "','"+JSON.stringify({name})+"') ON CONFLICT (key) DO UPDATE SET value=excluded.value;";
  const as=uid=>"SET LOCAL ROLE authenticated; SET LOCAL request.jwt.claim.sub='"+uid+"';";
  const fixture=`BEGIN; CREATE TABLE auth.sessions(user_id uuid, not_after timestamptz);
    INSERT INTO auth.sessions VALUES ('${admin}',NULL), ('${other}',NULL);
    ${setup}`;
  const first=fixture+as(admin)+insert('Temoin')+insert('NCL-INCORRECT')+insert(code)+insert(code)+'RESET ROLE;';
  const result=run(first+`SELECT (SELECT count(*) FROM ${relation}),
    (SELECT value::jsonb->>'name' FROM public.settings WHERE key='device_status_DEV_TEST'),
    (SELECT count(*) FROM ordivex_private.terminals);`+
    approval('TEST')+cleanup+`SELECT count(*) FROM ordivex_private.terminals WHERE user_id='${admin}'; ROLLBACK;`);
  assert.equal(result.replaceAll('\r',''),'1|NCL-INCORRECT|0\n1');
  assert.throws(()=>run(first+approval('ABCD')+'ROLLBACK;'));
  assert.throws(()=>run(first+as(other)+insert(code)+'RESET ROLE;'+approval('TEST')+'ROLLBACK;'));
  assert.throws(()=>run(first+'UPDATE '+relation+" SET seen=now()-interval '1 day';"+approval('TEST')+'ROLLBACK;'));
  assert.throws(()=>run(fixture+as(admin)+'SELECT * FROM '+relation+';ROLLBACK;'));
  assert.throws(()=>run(fixture+as(admin)+`INSERT INTO ${relation}(user_id,device) VALUES ('${admin}','DEV_TEST'); ROLLBACK;`));
  assert.equal(run('SELECT count(*) FROM ordivex_private.terminals;'),'0');
  console.log('Identification temporaire, collisions, refus et retrait vérifiés');
}
module.exports={challenge,statements,testPairing};
