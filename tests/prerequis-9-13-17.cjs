// node tests/prerequis-9-13-17.cjs
// Valide sur une instance PostgreSQL JETABLE :
//   1. que supabase_installation_complete_nouvelle_pharmacie.sql s'execute
//      toujours sans erreur apres l'ajout des colonnes cashRegister (9.13.17) ;
//   2. que diagnostic_prerequis_9_13_17.sql rend le bon verdict, sur une
//      pharmacie complete ET sur une pharmacie a laquelle il manque des choses.
// Aucun acces a une pharmacie reelle ni a la moindre variable de connexion.
'use strict';
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { randomBytes } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const bin = process.env.PG_BIN || (process.platform === 'win32' ? 'C:/Program Files/PostgreSQL/18/bin' : '');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ordivex-prereq-'));
const data = path.join(base, 'db');
const password = randomBytes(32).toString('hex');

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('PG')));
Object.assign(env, { PGHOST: '127.0.0.1', PGUSER: 'test_user', PGPASSWORD: password,
  PGDATABASE: 'postgres', PGCLIENTENCODING: 'UTF8' });
const opt = { env, windowsHide: true, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 };

function pg(cmd, args, input) {
  const stdio = cmd === 'pg_ctl' && args.includes('start') ? 'ignore' : 'pipe';
  const r = spawnSync(path.join(bin, cmd), args, { ...opt, stdio, input, timeout: 180000 });
  if (r.status !== 0) {
    const log = path.join(base, 'server.log');
    throw new Error(cmd + ' ' + (r.error || r.stderr || r.stdout ||
      (fs.existsSync(log) && fs.readFileSync(log, 'utf8').slice(-800)) || r.signal));
  }
  return (r.stdout || '').trim();
}
const psqlArgs = ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1'];
let batch = 0;
function sql(query, database = 'postgres') {
  const options = [...psqlArgs, '-d', database];
  if (query.length < 16000) return pg('psql', options, query);
  const file = path.join(base, 'batch-' + (++batch) + '.sql');
  fs.writeFileSync(file, query, { flag: 'wx', mode: 0o600 });
  return pg('psql', [...options, '-f', file]);
}

async function localPort() {
  const server = require('node:net').createServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = String(server.address().port);
      server.close(e => e ? reject(e) : resolve(port));
    });
  });
}

// Socle minimal attendu par les scripts : le schema auth de Supabase.
const socle = uid => `CREATE SCHEMA auth;
  CREATE TABLE auth.users(id uuid PRIMARY KEY);
  INSERT INTO auth.users VALUES ('${uid}');
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
  CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$SELECT current_user::text$$;
  GRANT USAGE ON SCHEMA auth TO anon, authenticated;
  CREATE PUBLICATION supabase_realtime;`;

(async () => {
  const passed = [];
  const check = (ok, label) => { assert.ok(ok, label); passed.push(label); };
  let started = false;
  try {
    const pwfile = path.join(base, 'pw');
    fs.writeFileSync(pwfile, password, { flag: 'wx', mode: 0o600 });
    pg('initdb', ['-D', data, '-U', 'test_user', '--pwfile=' + pwfile, '-A', 'scram-sha-256', '-E', 'UTF8']);
    const port = await localPort();
    Object.assign(env, { PGPORT: port });
    pg('pg_ctl', ['-D', data, '-l', path.join(base, 'server.log'), '-o',
      '-p ' + port + ' -h 127.0.0.1 -c listen_addresses=127.0.0.1 -c fsync=off', '-w', 'start']);
    started = true;
    sql("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;");

    const uid = '00000000-0000-4000-8000-000000000001';
    const diagnostic = read('diagnostic_prerequis_9_13_17.sql');

    // ── Pharmacie NEUVE : installation complete ──────────────────────────
    sql('CREATE DATABASE neuve');
    sql(socle(uid), 'neuve');
    const sortieInstall = sql(read('supabase_installation_complete_nouvelle_pharmacie.sql'), 'neuve');
    check(true, 'Le fichier d’installation s’execute sans erreur apres l’ajout 9.13.17');

    // Le fichier doit rendre lui-meme le verdict : un installateur ne doit pas
    // avoir a lancer un second script pour savoir si l'installation est bonne.
    check(/Fonction de stock \(ordivex_stock_apply\)\|OK/.test(sortieInstall),
      'L’installation rend elle-meme le diagnostic des prerequis');
    const controlesInstall = (sortieInstall.match(/^[1-5]\|/gm) || []).length;
    check(controlesInstall === 5, 'L’installation affiche les 5 controles (' + controlesInstall + ')');
    check(!/\|MANQUANT\||\|PARTIEL\|/.test(sortieInstall),
      'Installation neuve : aucun controle en MANQUANT ni PARTIEL');

    // Le nom du fichier a migrer doit etre inscrit en tete, pour que personne
    // n'ait a le deviner.
    const entete = read('supabase_installation_complete_nouvelle_pharmacie.sql').slice(0, 1200);
    check(/migration_caisse_colonnes_9_13_17\.sql/.test(entete),
      'Le nom du fichier a migrer est inscrit en tete du fichier d’installation');
    check(/diagnostic_prerequis_9_13_17\.sql/.test(entete),
      'Le diagnostic a lancer sur une pharmacie existante est nomme en tete');

    const colonnes = sql(`SELECT string_agg(column_name, ',' ORDER BY column_name)
      FROM information_schema.columns WHERE table_schema='public' AND table_name='cashRegister'
      AND column_name IN ('category','subCategory','description','employeeId','createdAt')`, 'neuve');
    check(colonnes === 'category,createdAt,description,employeeId,subCategory',
      'Les 5 colonnes cashRegister sont creees par l’installation');

    const verdictNeuf = sql(diagnostic, 'neuve');
    const lignesNeuf = verdictNeuf.split('\n').filter(Boolean);
    check(lignesNeuf.length === 5, 'Le diagnostic rend bien 5 controles');
    check(lignesNeuf.every(l => l.split('|')[2] === 'OK'),
      'Pharmacie neuve : les 5 controles sont OK\n' + verdictNeuf);

    // ── Pharmacie INCOMPLETE : colonnes retirees ────────────────────────
    // On retire ce que migration_caisse_colonnes_9_13_17.sql ajoute, pour
    // verifier que le diagnostic le detecte et le dit clairement.
    sql('CREATE DATABASE ancienne');
    sql(socle(uid), 'ancienne');
    sql(read('supabase_installation_complete_nouvelle_pharmacie.sql'), 'ancienne');
    sql(`ALTER TABLE public."cashRegister"
           DROP COLUMN category, DROP COLUMN "subCategory", DROP COLUMN description,
           DROP COLUMN "employeeId", DROP COLUMN "createdAt";`, 'ancienne');

    const verdictAncien = sql(diagnostic, 'ancienne');
    const parAncien = verdictAncien.split('\n').filter(Boolean).map(l => l.split('|'));
    check(parAncien[1][2] === 'MANQUANT', 'Colonne category absente : signalee MANQUANT');
    check(/migration_caisse_colonnes_9_13_17/.test(parAncien[1][3]),
      'Le diagnostic nomme le script a executer');
    check(/journal de caisse des AUTRES postes/.test(parAncien[1][3]),
      'Le diagnostic explique la consequence concrete');
    check(parAncien[2][2] === 'PARTIEL', 'Colonnes de detail absentes : signalees PARTIEL');
    check(/FACULTATIF/.test(parAncien[2][3]), 'Le detail est bien annonce comme facultatif');
    check(parAncien[0][2] === 'OK' && parAncien[3][2] === 'OK' && parAncien[4][2] === 'OK',
      'Les autres controles restent OK');

    // ── La migration repare, et elle est rejouable ───────────────────────
    sql(read('migration_caisse_colonnes_9_13_17.sql'), 'ancienne');
    sql(read('migration_caisse_colonnes_9_13_17.sql'), 'ancienne');
    check(true, 'La migration s’execute, et deux fois de suite sans erreur');
    const apres = sql(diagnostic, 'ancienne').split('\n').filter(Boolean).map(l => l.split('|'));
    check(apres.every(l => l[2] === 'OK'), 'Apres migration : les 5 controles sont OK');

    // ── Table absente : le diagnostic doit le dire ──────────────────────
    sql('DROP TABLE public."stockValueSnapshots" CASCADE;', 'ancienne');
    const sansTable = sql(diagnostic, 'ancienne').split('\n').filter(Boolean).map(l => l.split('|'));
    check(sansTable[3][2] === 'MANQUANT' && /stockValueSnapshots/.test(sansTable[3][3]),
      'Table manquante : nommee explicitement');

    console.log(JSON.stringify({ passed, failures: [] }, null, 2));
  } catch (error) {
    console.log(JSON.stringify({ passed, failures: [String(error.message || error)] }, null, 2));
    process.exitCode = 1;
  } finally {
    try { if (started) pg('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop']); } catch (_) {}
    fs.rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }, err => {
      if (err) console.warn('Dossier de test conserve', base);
    });
  }
})();
