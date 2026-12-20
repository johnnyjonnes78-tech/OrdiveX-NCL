// Les deux fichiers distribués sont autonomes dans le SQL Editor.
// node tests/prepare-supabase.cjs --write    pour les régénérer
// node tests/prepare-supabase.cjs --check    pour contrôler la cohérence
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const existing = 'supabase_mise_a_jour_pharmacie_existante_9_13_8.sql';
const fresh = 'supabase_installation_complete_nouvelle_pharmacie.sql';
const read = file => fs.readFileSync(path.join(root,file),'utf8').replace(/\r\n/g,'\n').trimEnd();

function body(file) {
  const sql = read(file);
  const parts = sql.match(/^BEGIN;\n([\s\S]+)\nCOMMIT;$/m);
  assert(parts && sql.endsWith('\nCOMMIT;') && !/^(?:BEGIN|COMMIT|ROLLBACK);/m.test(parts[1]),file);
  return parts[1];
}

function build() {
  const registry = body('migration_acces_9_13_8.sql');
  const access = body('activation_acces_9_13_8.sql');
  const ledger = body('migration_stock_9_13_8.sql');
  const employee = body('migration_connexion_employes_9_13_9.sql');
  const legacy = read('supabase_schema.sql');
  const start = legacy.indexOf('-- 1. TABLE PRODUCTS');
  assert(start>0 && (legacy.slice(0,start).match(/^DROP TABLE /gm)||[]).length===18);
  const schema = legacy.slice(start);
  const extras = read('supabase_nouvelle_pharmacie_complements.sql');
  const preamble = `-- Généré avec node tests/prepare-supabase.cjs --write
-- Vérifier le projet sélectionné. Exécuter le fichier entier dans le SQL Editor.
BEGIN;
SET LOCAL search_path = public, pg_temp;
SET LOCAL lock_timeout = '2s';`;

  const prepare = `-- OrdiveX 9.13.9 — Mise à jour des pharmacies existantes depuis la version 9.13.8 ou antérieure
-- Faire une sauvegarde et la vérifier avant toute intervention.
-- Premier passage en mode preparation. Les postes gardent leurs droits actuels.
-- Vérifier que les comptes employés sont actifs et synchronisés sur ce projet.
-- Pour la bascule, arrêter les écritures, vérifier les files et la version de TOUTES
-- les caisses. Remplacer 'preparation' par 'activation' uniquement dans le SET ci-dessous.
-- Pour la connexion automatique, utiliser OrdiveX 9.13.9 sur chaque poste.
${preamble}
SET LOCAL ordivex.mode_9138 = 'preparation';
DO $verification$
BEGIN
  IF current_setting('ordivex.mode_9138') NOT IN ('preparation','activation') THEN
    RAISE EXCEPTION 'Mode de mise à jour inconnu';
  END IF;
  IF to_regclass('public.products') IS NULL OR to_regclass('public.stock') IS NULL
    OR to_regclass('public.lots') IS NULL OR to_regclass('public.movements') IS NULL THEN
    RAISE EXCEPTION 'Schéma de pharmacie incomplet. Vérifier la cible et les tables avant de continuer.';
  END IF;
END;
$verification$;`;

  const create = `-- OrdiveX — INSTALLATION COMPLÈTE 9.13.9 sur un projet Supabase NEUF
-- Pour une pharmacie existante, utiliser uniquement ${existing}.
-- Initialiser le premier compte administrateur avant les connexions des employés.
-- Voir GUIDE_INSTALLATION_NOUVELLE_PHARMACIE.md.
${preamble}
SET LOCAL ordivex.mode_9138 = 'installation';
DO $verification$
BEGIN
  IF to_regnamespace('ordivex_private') IS NOT NULL OR EXISTS (
    SELECT FROM pg_class WHERE relnamespace='public'::regnamespace
      AND relkind IN ('r','p','v','m','f','S')
  ) THEN
    RAISE EXCEPTION 'Projet déjà utilisé. Installation refusée. Utiliser le script pour pharmacie existante.';
  END IF;
END;
$verification$;

-- PARTIE 1/3 — supabase_schema.sql sans les suppressions initiales
${schema}

-- PARTIE 2/3 — supabase_nouvelle_pharmacie_complements.sql
${extras}

-- Certains projets ne donnent aucun droit implicite au rôle authenticated.
-- Les restrictions de la partie 3 prennent effet dans la même transaction.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.invoices, public.shifts,
  public.insurances, public."insurancePayments" TO authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon;`;

  // Une installation existante doit disposer d'un poste de secours ou d'un
  // administrateur actif identifiable sans ambiguïté sur la base de la pharmacie.
  const guard = "IF NOT EXISTS (SELECT 1 FROM ordivex_private.terminals WHERE enabled)";
  assert.equal(access.split(guard).length,2);
  const guarded = access.replace(guard,
    `IF current_setting('ordivex.mode_9138') <> 'installation'
    AND NOT EXISTS (SELECT 1 FROM ordivex_private.terminals WHERE enabled)
    AND NOT EXISTS (
      SELECT FROM public.app_users a WHERE active IS TRUE AND role='admin'
        AND btrim(username)<>'' AND btrim(password::text)<>''
        AND NOT EXISTS (SELECT FROM public.app_users b WHERE b.id<>a.id
          AND lower(btrim(b.username))=lower(btrim(a.username)))
    )`).replace('Aucun poste autorisé.', 'Aucun poste autorisé ni administrateur actif unique.');
  const common = `-- PARTIE 3/3 — Registre des postes et gestion du stock 9.13.8
-- migration_acces_9_13_8.sql
DO $prepare_registry$
BEGIN
  IF to_regprocedure('public.ordivex_employee_login(text,text,text)') IS NULL THEN
    EXECUTE $registry_9138$
${registry}
$registry_9138$;
  END IF;
END;
$prepare_registry$;

-- L’éditeur Supabase ne prend pas en charge les inclusions de fichiers psql.
-- Les trois blocs suivants activent les droits, le stock et les comptes.
-- Aucune donnée saisie par un poste n’est interpolée.
DO $mise_a_jour$
BEGIN
  IF current_setting('ordivex.mode_9138') = 'preparation' THEN
    RETURN;
  END IF;
  IF current_setting('ordivex.mode_9138') NOT IN ('activation','installation') THEN
    RAISE EXCEPTION 'Mode de déploiement inconnu';
  END IF;
  -- activation_acces_9_13_8.sql
  EXECUTE $droits_9138$
${guarded}
$droits_9138$;
  -- migration_stock_9_13_8.sql
  EXECUTE $stock_9138$
${ledger}
$stock_9138$;
  EXECUTE $employees_9139$
${employee}
$employees_9139$;
END;
$mise_a_jour$;

NOTIFY pgrst, 'reload schema';
SELECT current_setting('ordivex.mode_9138') AS mode,
  (SELECT count(*) FROM ordivex_private.terminals WHERE enabled) AS postes_enregistres,
  (public.ordivex_terminal_status()->>'enforced')::boolean AS controle_actif,
  to_regprocedure('public.ordivex_stock_apply(jsonb)') IS NOT NULL AS fonction_stock_presente,
  to_regprocedure('public.ordivex_employee_login(text,text,text)') IS NOT NULL AS connexion_employes;
COMMIT;`;
  const pack = prefix => {
    const sql = (prefix+'\n\n'+common+'\n').replace(/[ \t]+$/gm,'');
    // Seules les fonctions de déconnexion et de limitation des essais retirent
    // leurs propres lignes techniques. Aucune suppression sur les données métier.
    const checked=sql.replace(/^\s*DELETE FROM ordivex_private\.(employee_sessions|login_limits) WHERE (account_id=OLD\.id|bucket IN \('s:'\|\|caller,account_bucket\));$/gm,'');
    assert(!/^\s*(DROP\s+(TABLE|SCHEMA)|TRUNCATE\s+(TABLE|public\.)|DELETE\s+FROM)\b/im.test(checked));
    assert.equal((sql.match(/^BEGIN;/gm)||[]).length,1);
    assert.equal((sql.match(/^COMMIT;/gm)||[]).length,1);
    return sql;
  };
  return new Map([[existing,pack(prepare)], [fresh,pack(create)]]);
}

function verify(write=false) {
  for (const [file,contents] of build()) {
    if (write) fs.writeFileSync(path.join(root,file),contents);
    if (read(file)+'\n'!==contents) throw Error('Script à régénérer — '+file);
    console.log('SQL vérifié',file);
  }
}
module.exports={build,verify,existing,fresh};
if (require.main===module) {
  assert(['--check','--write'].includes(process.argv[2]),'Utiliser --check ou --write');
  verify(process.argv[2]==='--write');
}
