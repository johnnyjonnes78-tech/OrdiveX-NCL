// node tests/supabase-stock-isolated.cjs produit une requête SQL de validation.
// Comparer le nom du projet de test avant exécution par le propriétaire.
// Deux schémas jetables, aucun enregistrement de la pharmacie ou d'auth.users lu.
const fs = require('node:fs');
const path = require('node:path');
const {randomBytes, randomUUID} = require('node:crypto');
function isolatedSchema() {
  const prefix = 'ordivex_qa_' + randomBytes(8).toString('hex');
  const vault = prefix + '_private';
  function isolate(file) {
    const body = fs.readFileSync(path.join(__dirname,'..',file),'utf8')
      .replace(/\r/g,'').replace(/^--.*$/gm,'')
      .replace(/^(BEGIN;|COMMIT;|ROLLBACK;|NOTIFY .*|CREATE SCHEMA IF NOT EXISTS .*)$/gm,'')
      .replaceAll('ordivex_private',vault).replaceAll('public.',prefix+'.')
      .replaceAll("n.nspname = 'public'", "n.nspname = '" + prefix + "'")
      .replaceAll('auth.users',vault+'.fake_users');
    if (/public\.|ordivex_private|auth\.users|^\s*(COMMIT;|ROLLBACK;|NOTIFY |CREATE SCHEMA )|\$ord_isolate\$|\$ord_script\$/im.test(body)) {
      throw Error('Script hors périmètre');
    }
    return 'EXECUTE $ord_script$' + body + '$ord_script$;';
  }
  const tables = ['products','stock','lots','movements','sales','"saleItems"','inventories','"inventoryAdjustments"'];
  const setup = tables.map(t=>`CREATE TABLE ${prefix}.${t} (LIKE public.${t} INCLUDING ALL);
    GRANT ALL ON ${prefix}.${t} TO anon,authenticated;
    ALTER TABLE ${prefix}.${t} ENABLE ROW LEVEL SECURITY;
    ${['inventories','"inventoryAdjustments"'].includes(t) ? '' : 'CREATE POLICY old_open ON '+prefix+'.'+t+' FOR ALL TO PUBLIC USING (true) WITH CHECK (true);'}`).join('\n');
  return {prefix, vault, setup, isolate, tables};
}
function build() {
  const {prefix, vault, setup, isolate} = isolatedSchema();
  const terminal = randomUUID(), other = randomUUID();
  return `DO $ord_isolate$
DECLARE
  result jsonb;
  denied boolean := false;
BEGIN
  BEGIN
    PERFORM set_config('lock_timeout','2s',true);
    CREATE SCHEMA ${prefix};
    CREATE SCHEMA ${vault};
    GRANT USAGE ON SCHEMA ${prefix} TO anon, authenticated;
    CREATE TABLE ${vault}.fake_users (id uuid PRIMARY KEY);
    INSERT INTO ${vault}.fake_users VALUES ('${terminal}'),('${other}');
    ${setup}
    ${isolate('migration_acces_9_13_8.sql')}
    INSERT INTO ${vault}.terminals(user_id,label) VALUES ('${terminal}','QA-9.13.8');
    ${isolate('activation_acces_9_13_8.sql')}
    ${isolate('migration_stock_9_13_8.sql')}
    ${isolate('tests/supabase-stock-check.sql')}
    SELECT jsonb_build_object('role',current_user,
      'approved', ${prefix}.ordivex_terminal_status()->'allowed',
      'enforced', ${prefix}.ordivex_terminal_status()->'enforced',
      'products',(SELECT count(*) FROM ${prefix}.products),
      'sales',(SELECT count(*) FROM ${prefix}.sales),
      'items',(SELECT count(*) FROM ${prefix}."saleItems"),
      'movements',(SELECT count(*) FROM ${prefix}.movements),
      'stock',(SELECT sum(quantity) FROM ${prefix}.stock),
      'lots',(SELECT sum(quantity) FROM ${prefix}.lots),
      'receipts',(SELECT count(*) FROM ${vault}.stock_operations)) INTO result;
    IF current_user <> 'authenticated' OR (result->>'approved')::boolean IS NOT TRUE OR
       (result->>'enforced')::boolean IS NOT TRUE OR (result->>'receipts')::int <> 3
      THEN RAISE EXCEPTION 'Acces ou recus invalides'; END IF;
    UPDATE ${prefix}.stock SET quantity=0;
    IF FOUND THEN RAISE EXCEPTION 'Modification directe'; END IF;
    RESET ROLE;
    PERFORM set_config('request.jwt.claim.sub','${other}',true);
    PERFORM set_config('request.jwt.claims','{"sub":"${other}","role":"authenticated"}',true);
    SET LOCAL ROLE authenticated;
    IF ${vault}.terminal_allowed() OR EXISTS (SELECT 1 FROM ${prefix}.stock)
      OR EXISTS (SELECT 1 FROM ${vault}.stock_operations) THEN RAISE EXCEPTION 'Lecture interdite'; END IF;
    BEGIN
      PERFORM ${prefix}.ordivex_stock_apply('{}');
    EXCEPTION WHEN insufficient_privilege THEN denied := true; END;
    IF NOT denied THEN RAISE EXCEPTION 'Poste non autorise accepte'; END IF;
    IF has_table_privilege('anon','${prefix}.stock','SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
       OR has_table_privilege('authenticated','${prefix}.stock','TRUNCATE,DELETE')
      THEN RAISE EXCEPTION 'Droits residuels'; END IF;
    result := result || jsonb_build_object('unregisteredBlocked',denied,'directUpdateBlocked',true);
    RAISE EXCEPTION USING ERRCODE='ZX001', MESSAGE='rollback test';
  EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL;
  END;
  IF result IS NULL OR to_regnamespace('${prefix}') IS NOT NULL OR to_regnamespace('${vault}') IS NOT NULL
    THEN RAISE EXCEPTION 'Test incomplet'; END IF;
  PERFORM set_config('ordivex.audit_test',result::text,true);
END; $ord_isolate$;
SELECT current_setting('ordivex.audit_test')::jsonb AS test,
  to_regnamespace('${prefix}') IS NULL AND to_regnamespace('${vault}') IS NULL AS nettoyage;`;
}
module.exports = build;
module.exports.isolatedSchema = isolatedSchema;
if (require.main === module) console.log('BEGIN;\n' + build() + '\nROLLBACK;');
