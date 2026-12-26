-- OrdiveX — INSTALLATION COMPLÈTE 9.13.17 sur un projet Supabase NEUF
--
-- CE FICHIER EST COMPLET : une pharmacie neuve n'a AUCUNE migration à exécuter
-- après lui. Il se termine par un diagnostic des prérequis dont les 5 contrôles
-- doivent tous valoir OK.
--
-- POUR UNE PHARMACIE DÉJÀ EN SERVICE, ne pas exécuter ce fichier. Exécuter, dans
-- cet ordre, uniquement ce que le diagnostic réclame :
--   1. diagnostic_prerequis_9_13_17.sql        (lecture seule — donne le verdict)
--   2. migration_caisse_colonnes_9_13_17.sql   (FICHIER À MIGRER en 9.13.17)
--   3. supabase_mise_a_jour_pharmacie_existante_9_13_8.sql  (si la fonction de
--      stock ordivex_stock_apply est signalée MANQUANTE)
--
-- Initialiser le premier compte administrateur avant les connexions des employés.
-- Voir GUIDE_INSTALLATION_NOUVELLE_PHARMACIE.md.
-- Généré avec node tests/prepare-supabase.cjs --write
-- Vérifier le projet sélectionné. Exécuter le fichier entier dans le SQL Editor.
BEGIN;
SET LOCAL search_path = public, pg_temp;
SET LOCAL lock_timeout = '2s';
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
-- 1. TABLE PRODUCTS — Catalogue des médicaments
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE products (
  id                      BIGINT PRIMARY KEY,
  code                    TEXT,
  name                    TEXT,
  dci                     TEXT,
  brand                   TEXT,
  form                    TEXT,
  dosage                  TEXT,
  category                TEXT,
  "requiresPrescription"  BOOLEAN DEFAULT false,
  "minStock"              INTEGER DEFAULT 10,
  "salePrice"             NUMERIC DEFAULT 0,
  "purchasePrice"         NUMERIC DEFAULT 0,
  "vatRate"               NUMERIC DEFAULT 0,
  unit                    TEXT DEFAULT 'boîte',
  status                  TEXT DEFAULT 'active',
  "expiryDate"            TEXT,
  -- ═══ NOTICE MÉDICALE (Feature 4) ═══
  "dosageInstructions"    TEXT,
  "precautions"           TEXT,
  "contraindications"     TEXT,
  "sideEffects"           TEXT,
  "medicalNotice"         TEXT,
  -- ═══ DÉCONDITIONNEMENT (Feature 1) ═══
  "unitsPerBox"           INTEGER DEFAULT 1,
  "pricePerUnit"          NUMERIC DEFAULT 0,
  "allowUnitSale"         BOOLEAN DEFAULT false,
  "notices"               TEXT,
  "interactions"          TEXT,
  "dosageForm"            TEXT,
  "costPrice"             NUMERIC,
  "hasLots"               BOOLEAN,
  "sellPrice"             NUMERIC,
  "subUnitsPerBox"        INTEGER,
  "pricePerSubUnit"       NUMERIC,
  "isControlled"          BOOLEAN,
  "controlledClass"       TEXT,
  "manufacturer"          TEXT,
  "noticePdfUrl"          TEXT,
  "updatedAt"             BIGINT
);

-- ═══════════════════════════════════════════════════════════════
-- 2. TABLE LOTS — Gestion des lots
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE lots (
  id                      BIGINT PRIMARY KEY,
  "productId"             BIGINT,
  "lotNumber"             TEXT,
  "expiryDate"            TEXT,
  quantity                INTEGER DEFAULT 0,
  "initialQuantity"       INTEGER DEFAULT 0,
  "supplierId"            BIGINT,
  "receiptDate"           TEXT,
  status                  TEXT DEFAULT 'active',
  "updatedAt"             BIGINT,
  "destroyedQty"          INTEGER DEFAULT 0,
  "destructionDate"       TEXT,
  "destructionReason"     TEXT,
  "destructionMethod"     TEXT,
  "destructionWitnesses"  TEXT,
  "destructionBy"         TEXT,
  "invoiceId"             BIGINT,
  "invoiceRef"            TEXT,
  "productionDate"        TEXT,
  "manufactureDate"       TEXT,
  supplier                TEXT,
  location                TEXT DEFAULT 'rayon',
  "createdAt"             BIGINT
);

-- ═══════════════════════════════════════════════════════════════
-- 3. TABLE STOCK — État du stock par produit
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE stock (
  id                  BIGINT PRIMARY KEY,
  "productId"         BIGINT,
  quantity            INTEGER DEFAULT 0,
  "reservedQuantity"  INTEGER DEFAULT 0,
  "lastUpdated"       BIGINT,
  "lastUpdate"        TEXT,
  "minQuantity"       INTEGER,
  "updatedAt"         BIGINT
);

-- ═══════════════════════════════════════════════════════════════
-- 4. TABLE MOVEMENTS — Historique des mouvements
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE movements (
  id            BIGINT PRIMARY KEY,
  "productId"   BIGINT,
  type          TEXT,
  "subType"     TEXT,
  quantity      INTEGER DEFAULT 0,
  "lotNumber"   TEXT,
  date          TEXT,
  "userId"      BIGINT,
  note          TEXT,
  reference     TEXT,
  "invoiceRef"  TEXT,
  "updatedAt"   BIGINT
);

-- ═══════════════════════════════════════════════════════════════
-- 5. TABLE SUPPLIERS — Fournisseurs
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE suppliers (
  id              BIGINT PRIMARY KEY,
  name            TEXT,
  contact         TEXT,
  phone           TEXT,
  email           TEXT,
  address         TEXT,
  status          TEXT DEFAULT 'active',
  "agrément"      TEXT,
  "paymentTerms"  INTEGER DEFAULT 30,
  complaints      TEXT,
  rating          NUMERIC,
  "contactName"   TEXT,
  "contactPhone"  TEXT,
  "contactEmail"  TEXT,
  "leadTime"      INTEGER,
  notes           TEXT,
  specialty       TEXT,
  note            TEXT,
  "updatedAt"     BIGINT
);

-- ═══════════════════════════════════════════════════════════════
-- 6. TABLE PURCHASE_ORDERS — Bons de commande
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE "purchaseOrders" (
  id              BIGINT PRIMARY KEY,
  "supplierId"    BIGINT,
  "orderNumber"   TEXT,
  status          TEXT DEFAULT 'draft',
  date            TEXT,
  "expectedDate"  TEXT,
  "totalAmount"   NUMERIC DEFAULT 0,
  items           JSONB,
  note            TEXT,
  "createdBy"     BIGINT,
  "receivedAt"    TEXT,
  "receiveNote"   TEXT,
  "hasNonConformity" BOOLEAN DEFAULT false,
  "importedAt"    TEXT,
  "updatedAt"     BIGINT
);

-- ═══════════════════════════════════════════════════════════════
-- 6.5. TABLE INVOICES — Factures fournisseurs professionnelles
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE invoices (
  id              BIGINT PRIMARY KEY,
  "invoiceNumber" TEXT,
  "supplierId"    BIGINT,
  "supplierName"  TEXT,
  date            TEXT,
  "totalAmount"   NUMERIC DEFAULT 0,
  items           JSONB,
  status          TEXT DEFAULT 'draft',
  "paymentMethod" TEXT,
  note            TEXT,
  "createdBy"     BIGINT,
  "createdAt"     BIGINT,
  "updatedAt"     BIGINT
);

-- ═══════════════════════════════════════════════════════════════
-- 7. TABLE PATIENTS — Dossiers patients
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE patients (
  id          BIGINT PRIMARY KEY,
  name        TEXT,
  phone       TEXT,
  dob         TEXT,
  allergies   TEXT,
  address     TEXT,
  assurances  JSONB, -- Tableau d'assurances [{"name": "CNSS", "coverage": 80, "ref": "123"}]
  "updatedAt" BIGINT
);

-- ═══════════════════════════════════════════════════════════════
-- 8. TABLE PRESCRIPTIONS — Ordonnances médicales
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE prescriptions (
  id            BIGINT PRIMARY KEY,
  "patientId"   BIGINT,
  date          TEXT,
  status        TEXT DEFAULT 'pending',
  "doctorName"  TEXT,
  items         JSONB,
  note          TEXT,
  "updatedAt"   BIGINT
);

-- ═══════════════════════════════════════════════════════════════
-- 9. TABLE SALES — Ventes
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE sales (
  id                BIGINT PRIMARY KEY,
  date              TEXT,
  "patientId"       BIGINT,
  "patientName"     TEXT,
  "patientPhone"    TEXT,
  "userId"          BIGINT,
  "sellerName"      TEXT,
  total             NUMERIC DEFAULT 0,
  subtotal          NUMERIC DEFAULT 0,
  discount          NUMERIC DEFAULT 0,
  "paymentMethod"   TEXT,
  "mmPhone"         TEXT,
  status            TEXT DEFAULT 'completed',
  "prescriptionId"  BIGINT,
  "prescriptionRef" TEXT,
  "doctorName"      TEXT,
  "itemCount"       INTEGER DEFAULT 0,
  "creditDueDate"   TEXT,
  "cashReceived"    NUMERIC,
  "returnStatus"    TEXT,
  "lastReturnId"    BIGINT,
  "lastReturnDate"  TEXT,
  "insuranceDetails" JSONB, -- Détails de prise en charge multi-assurances
  "updatedAt"       BIGINT
);

-- ═══════════════════════════════════════════════════════════════
-- 10. TABLE SALE_ITEMS — Détails des lignes de vente
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE "saleItems" (
  id              BIGINT PRIMARY KEY,
  "saleId"        BIGINT,
  "productId"     BIGINT,
  "productName"   TEXT,
  quantity        INTEGER DEFAULT 0,
  "unitPrice"     NUMERIC DEFAULT 0,
  "purchasePrice" NUMERIC DEFAULT 0,
  "lotId"         BIGINT,
  total           NUMERIC DEFAULT 0,
  "updatedAt"     BIGINT
);

-- ═══════════════════════════════════════════════════════════════
-- 11. TABLE ALERTS — Alertes système
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE alerts (
  id            BIGINT PRIMARY KEY,
  type          TEXT,
  "productId"   BIGINT,
  "productName" TEXT,
  message       TEXT,
  status        TEXT DEFAULT 'unread',
  date          BIGINT,
  priority      TEXT DEFAULT 'medium',
  "lotId"       BIGINT,
  "updatedAt"   BIGINT
);

-- ═══════════════════════════════════════════════════════════════
-- 12. TABLE RETURNS — Retours clients
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE "returns" (
  id              BIGINT PRIMARY KEY,
  "saleId"        BIGINT,
  "saleRef"       TEXT,
  "patientId"     BIGINT,
  "patientName"   TEXT,
  date            TEXT,
  reason          TEXT,
  items           JSONB,
  "refundAmount"  NUMERIC DEFAULT 0,
  "isFullReturn"  BOOLEAN DEFAULT false,
  status          TEXT DEFAULT 'approved',
  "paymentMethod" TEXT,
  "processedBy"   TEXT,
  "updatedAt"     BIGINT
);

-- ═══════════════════════════════════════════════════════════════
-- 13. TABLE CASH_REGISTER — Caisse journalière & Clôtures
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE "cashRegister" (
  id                BIGINT PRIMARY KEY,
  type              TEXT, -- 'income', 'expense', 'closure'
  amount            NUMERIC DEFAULT 0,
  "paymentMethod"   TEXT,
  reason            TEXT,
  date              TEXT,
  "timestamp"       BIGINT,
  "userId"          BIGINT,
  "closedAt"        BIGINT,
  "closedBy"        TEXT,
  "openingFund"     NUMERIC DEFAULT 0,
  "expectedCash"    NUMERIC DEFAULT 0,
  "physicalCash"    NUMERIC DEFAULT 0,
  "totalSales"      NUMERIC DEFAULT 0,
  "transactionCount" BIGINT DEFAULT 0,
  "note"            TEXT,
  "updatedAt"       BIGINT
);

-- ═══════════════════════════════════════════════════════════════
-- 14. TABLE AUDIT_LOG — Journal d'audit (traçabilité)
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE "auditLog" (
  id          BIGINT PRIMARY KEY,
  "userId"    BIGINT,
  username    TEXT,
  action      TEXT,
  entity      TEXT,
  "entityId"  BIGINT,
  details     JSONB,
  "timestamp" BIGINT,
  ip          TEXT,
  "updatedAt" BIGINT
);

-- ═══════════════════════════════════════════════════════════════
-- 15. TABLE APP_USERS — Gestion des utilisateurs
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE "app_users" (
  id          BIGINT PRIMARY KEY,
  name        TEXT,
  email       TEXT,
  username    TEXT UNIQUE,
  password    TEXT,
  role        TEXT,
  active      BOOLEAN DEFAULT true,
  "updatedAt" BIGINT
);

-- ═══════════════════════════════════════════════════════════════
-- 16. TABLE SETTINGS — Paramètres clé/valeur
-- ═══════════════════════════════════════════════════════════════
CREATE TABLE settings (
  key         TEXT PRIMARY KEY,
  value       TEXT,
  "updatedAt" BIGINT
);

-- ═══════════════════════════════════════════════════════════════

-- ═══════════════════════════════════════════════════════════════
-- 18. MIGRATION — Ajout colonnes manquantes (v3.6.0)
-- ═══════════════════════════════════════════════════════════════

ALTER TABLE lots ADD COLUMN IF NOT EXISTS "destroyedQty" INTEGER DEFAULT 0;
ALTER TABLE lots ADD COLUMN IF NOT EXISTS "destructionDate" TEXT;
ALTER TABLE lots ADD COLUMN IF NOT EXISTS "destructionReason" TEXT;
ALTER TABLE lots ADD COLUMN IF NOT EXISTS "destructionMethod" TEXT;
ALTER TABLE lots ADD COLUMN IF NOT EXISTS "destructionWitnesses" TEXT;
ALTER TABLE lots ADD COLUMN IF NOT EXISTS "destructionBy" TEXT;

ALTER TABLE alerts ADD COLUMN IF NOT EXISTS "lotId" BIGINT;

-- ═══════════════════════════════════════════════════════════════
-- 19. MIGRATION — Colonnes manquantes purchaseOrders (v4.0.1)
-- ═══════════════════════════════════════════════════════════════

ALTER TABLE "purchaseOrders" ADD COLUMN IF NOT EXISTS "orderNumber" TEXT;
ALTER TABLE "purchaseOrders" ADD COLUMN IF NOT EXISTS "expectedDate" TEXT;
ALTER TABLE "purchaseOrders" ADD COLUMN IF NOT EXISTS note TEXT;
ALTER TABLE "purchaseOrders" ADD COLUMN IF NOT EXISTS "createdBy" BIGINT;
ALTER TABLE "purchaseOrders" ADD COLUMN IF NOT EXISTS "receivedAt" TEXT;
ALTER TABLE "purchaseOrders" ADD COLUMN IF NOT EXISTS "receiveNote" TEXT;
ALTER TABLE "purchaseOrders" ADD COLUMN IF NOT EXISTS "hasNonConformity" BOOLEAN DEFAULT false;

-- ═══════════════════════════════════════════════════════════════
-- 20. MIGRATION — Ajout Factures & Liaisons (v4.1.0)
-- ═══════════════════════════════════════════════════════════════

ALTER TABLE lots ADD COLUMN IF NOT EXISTS "invoiceId" BIGINT;
ALTER TABLE lots ADD COLUMN IF NOT EXISTS "invoiceRef" TEXT;
ALTER TABLE lots ADD COLUMN IF NOT EXISTS "location" TEXT DEFAULT 'rayon';

ALTER TABLE movements ADD COLUMN IF NOT EXISTS "invoiceRef" TEXT;

-- ═══════════════════════════════════════════════════════════════
-- ✅ TERMINÉ — Toutes les tables sont prêtes. v4.0.1-stable
-- ═══════════════════════════════════════════════════════════════

-- ═══════════════════════════════════════════════════════════════
-- 17. SÉCURITÉ — Row Level Security (RLS Strict)
-- ═══════════════════════════════════════════════════════════════

-- RLS pour products
ALTER TABLE "products" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "products_policy_select" ON "products";
CREATE POLICY "products_policy_select" ON "products" FOR SELECT USING (true);
DROP POLICY IF EXISTS "products_policy_insert" ON "products";
CREATE POLICY "products_policy_insert" ON "products" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "products_policy_update" ON "products";
CREATE POLICY "products_policy_update" ON "products" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "products_policy_delete" ON "products";
CREATE POLICY "products_policy_delete" ON "products" FOR DELETE USING (true);

-- RLS pour lots
ALTER TABLE "lots" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "lots_policy_select" ON "lots";
CREATE POLICY "lots_policy_select" ON "lots" FOR SELECT USING (true);
DROP POLICY IF EXISTS "lots_policy_insert" ON "lots";
CREATE POLICY "lots_policy_insert" ON "lots" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "lots_policy_update" ON "lots";
CREATE POLICY "lots_policy_update" ON "lots" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "lots_policy_delete" ON "lots";
CREATE POLICY "lots_policy_delete" ON "lots" FOR DELETE USING (true);

-- RLS pour stock
ALTER TABLE "stock" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "stock_policy_select" ON "stock";
CREATE POLICY "stock_policy_select" ON "stock" FOR SELECT USING (true);
DROP POLICY IF EXISTS "stock_policy_insert" ON "stock";
CREATE POLICY "stock_policy_insert" ON "stock" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "stock_policy_update" ON "stock";
CREATE POLICY "stock_policy_update" ON "stock" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "stock_policy_delete" ON "stock";
CREATE POLICY "stock_policy_delete" ON "stock" FOR DELETE USING (true);

-- RLS pour movements
ALTER TABLE "movements" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "movements_policy_select" ON "movements";
CREATE POLICY "movements_policy_select" ON "movements" FOR SELECT USING (true);
DROP POLICY IF EXISTS "movements_policy_insert" ON "movements";
CREATE POLICY "movements_policy_insert" ON "movements" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "movements_policy_update" ON "movements";
CREATE POLICY "movements_policy_update" ON "movements" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "movements_policy_delete" ON "movements";
CREATE POLICY "movements_policy_delete" ON "movements" FOR DELETE USING (true);

-- RLS pour suppliers
ALTER TABLE "suppliers" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "suppliers_policy_select" ON "suppliers";
CREATE POLICY "suppliers_policy_select" ON "suppliers" FOR SELECT USING (true);
DROP POLICY IF EXISTS "suppliers_policy_insert" ON "suppliers";
CREATE POLICY "suppliers_policy_insert" ON "suppliers" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "suppliers_policy_update" ON "suppliers";
CREATE POLICY "suppliers_policy_update" ON "suppliers" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "suppliers_policy_delete" ON "suppliers";
CREATE POLICY "suppliers_policy_delete" ON "suppliers" FOR DELETE USING (true);

-- RLS pour purchaseOrders
ALTER TABLE "purchaseOrders" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "purchaseOrders_policy_select" ON "purchaseOrders";
CREATE POLICY "purchaseOrders_policy_select" ON "purchaseOrders" FOR SELECT USING (true);
DROP POLICY IF EXISTS "purchaseOrders_policy_insert" ON "purchaseOrders";
CREATE POLICY "purchaseOrders_policy_insert" ON "purchaseOrders" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "purchaseOrders_policy_update" ON "purchaseOrders";
CREATE POLICY "purchaseOrders_policy_update" ON "purchaseOrders" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "purchaseOrders_policy_delete" ON "purchaseOrders";
CREATE POLICY "purchaseOrders_policy_delete" ON "purchaseOrders" FOR DELETE USING (true);

-- RLS pour invoices
ALTER TABLE "invoices" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "invoices_policy_select" ON "invoices";
CREATE POLICY "invoices_policy_select" ON "invoices" FOR SELECT USING (true);
DROP POLICY IF EXISTS "invoices_policy_insert" ON "invoices";
CREATE POLICY "invoices_policy_insert" ON "invoices" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "invoices_policy_update" ON "invoices";
CREATE POLICY "invoices_policy_update" ON "invoices" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "invoices_policy_delete" ON "invoices";
CREATE POLICY "invoices_policy_delete" ON "invoices" FOR DELETE USING (true);

-- RLS pour patients
ALTER TABLE "patients" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "patients_policy_select" ON "patients";
CREATE POLICY "patients_policy_select" ON "patients" FOR SELECT USING (true);
DROP POLICY IF EXISTS "patients_policy_insert" ON "patients";
CREATE POLICY "patients_policy_insert" ON "patients" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "patients_policy_update" ON "patients";
CREATE POLICY "patients_policy_update" ON "patients" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "patients_policy_delete" ON "patients";
CREATE POLICY "patients_policy_delete" ON "patients" FOR DELETE USING (true);

-- RLS pour prescriptions
ALTER TABLE "prescriptions" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "prescriptions_policy_select" ON "prescriptions";
CREATE POLICY "prescriptions_policy_select" ON "prescriptions" FOR SELECT USING (true);
DROP POLICY IF EXISTS "prescriptions_policy_insert" ON "prescriptions";
CREATE POLICY "prescriptions_policy_insert" ON "prescriptions" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "prescriptions_policy_update" ON "prescriptions";
CREATE POLICY "prescriptions_policy_update" ON "prescriptions" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "prescriptions_policy_delete" ON "prescriptions";
CREATE POLICY "prescriptions_policy_delete" ON "prescriptions" FOR DELETE USING (true);

-- RLS pour sales
ALTER TABLE "sales" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "sales_policy_select" ON "sales";
CREATE POLICY "sales_policy_select" ON "sales" FOR SELECT USING (true);
DROP POLICY IF EXISTS "sales_policy_insert" ON "sales";
CREATE POLICY "sales_policy_insert" ON "sales" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "sales_policy_update" ON "sales";
CREATE POLICY "sales_policy_update" ON "sales" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "sales_policy_delete" ON "sales";
CREATE POLICY "sales_policy_delete" ON "sales" FOR DELETE USING (true);

-- RLS pour saleItems
ALTER TABLE "saleItems" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "saleItems_policy_select" ON "saleItems";
CREATE POLICY "saleItems_policy_select" ON "saleItems" FOR SELECT USING (true);
DROP POLICY IF EXISTS "saleItems_policy_insert" ON "saleItems";
CREATE POLICY "saleItems_policy_insert" ON "saleItems" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "saleItems_policy_update" ON "saleItems";
CREATE POLICY "saleItems_policy_update" ON "saleItems" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "saleItems_policy_delete" ON "saleItems";
CREATE POLICY "saleItems_policy_delete" ON "saleItems" FOR DELETE USING (true);

-- RLS pour alerts
ALTER TABLE "alerts" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "alerts_policy_select" ON "alerts";
CREATE POLICY "alerts_policy_select" ON "alerts" FOR SELECT USING (true);
DROP POLICY IF EXISTS "alerts_policy_insert" ON "alerts";
CREATE POLICY "alerts_policy_insert" ON "alerts" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "alerts_policy_update" ON "alerts";
CREATE POLICY "alerts_policy_update" ON "alerts" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "alerts_policy_delete" ON "alerts";
CREATE POLICY "alerts_policy_delete" ON "alerts" FOR DELETE USING (true);

-- RLS pour returns
ALTER TABLE "returns" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "returns_policy_select" ON "returns";
CREATE POLICY "returns_policy_select" ON "returns" FOR SELECT USING (true);
DROP POLICY IF EXISTS "returns_policy_insert" ON "returns";
CREATE POLICY "returns_policy_insert" ON "returns" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "returns_policy_update" ON "returns";
CREATE POLICY "returns_policy_update" ON "returns" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "returns_policy_delete" ON "returns";
CREATE POLICY "returns_policy_delete" ON "returns" FOR DELETE USING (true);

-- RLS pour cashRegister
ALTER TABLE "cashRegister" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "cashRegister_policy_select" ON "cashRegister";
CREATE POLICY "cashRegister_policy_select" ON "cashRegister" FOR SELECT USING (true);
DROP POLICY IF EXISTS "cashRegister_policy_insert" ON "cashRegister";
CREATE POLICY "cashRegister_policy_insert" ON "cashRegister" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "cashRegister_policy_update" ON "cashRegister";
CREATE POLICY "cashRegister_policy_update" ON "cashRegister" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "cashRegister_policy_delete" ON "cashRegister";
CREATE POLICY "cashRegister_policy_delete" ON "cashRegister" FOR DELETE USING (true);

-- RLS pour auditLog
ALTER TABLE "auditLog" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "auditLog_policy_select" ON "auditLog";
CREATE POLICY "auditLog_policy_select" ON "auditLog" FOR SELECT USING (true);
DROP POLICY IF EXISTS "auditLog_policy_insert" ON "auditLog";
CREATE POLICY "auditLog_policy_insert" ON "auditLog" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "auditLog_policy_update" ON "auditLog";
CREATE POLICY "auditLog_policy_update" ON "auditLog" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "auditLog_policy_delete" ON "auditLog";
CREATE POLICY "auditLog_policy_delete" ON "auditLog" FOR DELETE USING (true);

-- RLS pour app_users
ALTER TABLE "app_users" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "app_users_policy_select" ON "app_users";
CREATE POLICY "app_users_policy_select" ON "app_users" FOR SELECT USING (true);
DROP POLICY IF EXISTS "app_users_policy_insert" ON "app_users";
CREATE POLICY "app_users_policy_insert" ON "app_users" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "app_users_policy_update" ON "app_users";
CREATE POLICY "app_users_policy_update" ON "app_users" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "app_users_policy_delete" ON "app_users";
CREATE POLICY "app_users_policy_delete" ON "app_users" FOR DELETE USING (true);

-- RLS pour settings
ALTER TABLE "settings" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "settings_policy_select" ON "settings";
CREATE POLICY "settings_policy_select" ON "settings" FOR SELECT USING (true);
DROP POLICY IF EXISTS "settings_policy_insert" ON "settings";
CREATE POLICY "settings_policy_insert" ON "settings" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "settings_policy_update" ON "settings";
CREATE POLICY "settings_policy_update" ON "settings" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "settings_policy_delete" ON "settings";
CREATE POLICY "settings_policy_delete" ON "settings" FOR DELETE USING (true);

ALTER TABLE "purchaseOrders" ADD COLUMN IF NOT EXISTS "createdBy" BIGINT;
ALTER TABLE "purchaseOrders" ADD COLUMN IF NOT EXISTS "receivedAt" TEXT;
ALTER TABLE "purchaseOrders" ADD COLUMN IF NOT EXISTS "receiveNote" TEXT;
ALTER TABLE "purchaseOrders" ADD COLUMN IF NOT EXISTS "hasNonConformity" BOOLEAN DEFAULT false;

-- ═══════════════════════════════════════════════════════════════
-- ✅ TERMINÉ — Toutes les tables sont prêtes. v4.0.1-stable
-- ═══════════════════════════════════════════════════════════════

-- ═══════════════════════════════════════════════════════════════
-- 17. SÉCURITÉ — Row Level Security (RLS Strict)
-- ═══════════════════════════════════════════════════════════════

-- RLS pour products
ALTER TABLE "products" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "products_policy_select" ON "products";
CREATE POLICY "products_policy_select" ON "products" FOR SELECT USING (true);
DROP POLICY IF EXISTS "products_policy_insert" ON "products";
CREATE POLICY "products_policy_insert" ON "products" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "products_policy_update" ON "products";
CREATE POLICY "products_policy_update" ON "products" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "products_policy_delete" ON "products";
CREATE POLICY "products_policy_delete" ON "products" FOR DELETE USING (true);

-- RLS pour lots
ALTER TABLE "lots" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "lots_policy_select" ON "lots";
CREATE POLICY "lots_policy_select" ON "lots" FOR SELECT USING (true);
DROP POLICY IF EXISTS "lots_policy_insert" ON "lots";
CREATE POLICY "lots_policy_insert" ON "lots" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "lots_policy_update" ON "lots";
CREATE POLICY "lots_policy_update" ON "lots" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "lots_policy_delete" ON "lots";
CREATE POLICY "lots_policy_delete" ON "lots" FOR DELETE USING (true);

-- RLS pour stock
ALTER TABLE "stock" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "stock_policy_select" ON "stock";
CREATE POLICY "stock_policy_select" ON "stock" FOR SELECT USING (true);
DROP POLICY IF EXISTS "stock_policy_insert" ON "stock";
CREATE POLICY "stock_policy_insert" ON "stock" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "stock_policy_update" ON "stock";
CREATE POLICY "stock_policy_update" ON "stock" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "stock_policy_delete" ON "stock";
CREATE POLICY "stock_policy_delete" ON "stock" FOR DELETE USING (true);

-- RLS pour movements
ALTER TABLE "movements" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "movements_policy_select" ON "movements";
CREATE POLICY "movements_policy_select" ON "movements" FOR SELECT USING (true);
DROP POLICY IF EXISTS "movements_policy_insert" ON "movements";
CREATE POLICY "movements_policy_insert" ON "movements" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "movements_policy_update" ON "movements";
CREATE POLICY "movements_policy_update" ON "movements" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "movements_policy_delete" ON "movements";
CREATE POLICY "movements_policy_delete" ON "movements" FOR DELETE USING (true);

-- RLS pour suppliers
ALTER TABLE "suppliers" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "suppliers_policy_select" ON "suppliers";
CREATE POLICY "suppliers_policy_select" ON "suppliers" FOR SELECT USING (true);
DROP POLICY IF EXISTS "suppliers_policy_insert" ON "suppliers";
CREATE POLICY "suppliers_policy_insert" ON "suppliers" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "suppliers_policy_update" ON "suppliers";
CREATE POLICY "suppliers_policy_update" ON "suppliers" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "suppliers_policy_delete" ON "suppliers";
CREATE POLICY "suppliers_policy_delete" ON "suppliers" FOR DELETE USING (true);

-- RLS pour purchaseOrders
ALTER TABLE "purchaseOrders" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "purchaseOrders_policy_select" ON "purchaseOrders";
CREATE POLICY "purchaseOrders_policy_select" ON "purchaseOrders" FOR SELECT USING (true);
DROP POLICY IF EXISTS "purchaseOrders_policy_insert" ON "purchaseOrders";
CREATE POLICY "purchaseOrders_policy_insert" ON "purchaseOrders" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "purchaseOrders_policy_update" ON "purchaseOrders";
CREATE POLICY "purchaseOrders_policy_update" ON "purchaseOrders" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "purchaseOrders_policy_delete" ON "purchaseOrders";
CREATE POLICY "purchaseOrders_policy_delete" ON "purchaseOrders" FOR DELETE USING (true);

-- RLS pour invoices
ALTER TABLE "invoices" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "invoices_policy_select" ON "invoices";
CREATE POLICY "invoices_policy_select" ON "invoices" FOR SELECT USING (true);
DROP POLICY IF EXISTS "invoices_policy_insert" ON "invoices";
CREATE POLICY "invoices_policy_insert" ON "invoices" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "invoices_policy_update" ON "invoices";
CREATE POLICY "invoices_policy_update" ON "invoices" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "invoices_policy_delete" ON "invoices";
CREATE POLICY "invoices_policy_delete" ON "invoices" FOR DELETE USING (true);

-- RLS pour patients
ALTER TABLE "patients" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "patients_policy_select" ON "patients";
CREATE POLICY "patients_policy_select" ON "patients" FOR SELECT USING (true);
DROP POLICY IF EXISTS "patients_policy_insert" ON "patients";
CREATE POLICY "patients_policy_insert" ON "patients" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "patients_policy_update" ON "patients";
CREATE POLICY "patients_policy_update" ON "patients" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "patients_policy_delete" ON "patients";
CREATE POLICY "patients_policy_delete" ON "patients" FOR DELETE USING (true);

-- RLS pour prescriptions
ALTER TABLE "prescriptions" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "prescriptions_policy_select" ON "prescriptions";
CREATE POLICY "prescriptions_policy_select" ON "prescriptions" FOR SELECT USING (true);
DROP POLICY IF EXISTS "prescriptions_policy_insert" ON "prescriptions";
CREATE POLICY "prescriptions_policy_insert" ON "prescriptions" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "prescriptions_policy_update" ON "prescriptions";
CREATE POLICY "prescriptions_policy_update" ON "prescriptions" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "prescriptions_policy_delete" ON "prescriptions";
CREATE POLICY "prescriptions_policy_delete" ON "prescriptions" FOR DELETE USING (true);

-- RLS pour sales
ALTER TABLE "sales" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "sales_policy_select" ON "sales";
CREATE POLICY "sales_policy_select" ON "sales" FOR SELECT USING (true);
DROP POLICY IF EXISTS "sales_policy_insert" ON "sales";
CREATE POLICY "sales_policy_insert" ON "sales" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "sales_policy_update" ON "sales";
CREATE POLICY "sales_policy_update" ON "sales" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "sales_policy_delete" ON "sales";
CREATE POLICY "sales_policy_delete" ON "sales" FOR DELETE USING (true);

-- RLS pour saleItems
ALTER TABLE "saleItems" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "saleItems_policy_select" ON "saleItems";
CREATE POLICY "saleItems_policy_select" ON "saleItems" FOR SELECT USING (true);
DROP POLICY IF EXISTS "saleItems_policy_insert" ON "saleItems";
CREATE POLICY "saleItems_policy_insert" ON "saleItems" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "saleItems_policy_update" ON "saleItems";
CREATE POLICY "saleItems_policy_update" ON "saleItems" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "saleItems_policy_delete" ON "saleItems";
CREATE POLICY "saleItems_policy_delete" ON "saleItems" FOR DELETE USING (true);

-- RLS pour alerts
ALTER TABLE "alerts" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "alerts_policy_select" ON "alerts";
CREATE POLICY "alerts_policy_select" ON "alerts" FOR SELECT USING (true);
DROP POLICY IF EXISTS "alerts_policy_insert" ON "alerts";
CREATE POLICY "alerts_policy_insert" ON "alerts" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "alerts_policy_update" ON "alerts";
CREATE POLICY "alerts_policy_update" ON "alerts" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "alerts_policy_delete" ON "alerts";
CREATE POLICY "alerts_policy_delete" ON "alerts" FOR DELETE USING (true);

-- RLS pour returns
ALTER TABLE "returns" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "returns_policy_select" ON "returns";
CREATE POLICY "returns_policy_select" ON "returns" FOR SELECT USING (true);
DROP POLICY IF EXISTS "returns_policy_insert" ON "returns";
CREATE POLICY "returns_policy_insert" ON "returns" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "returns_policy_update" ON "returns";
CREATE POLICY "returns_policy_update" ON "returns" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "returns_policy_delete" ON "returns";
CREATE POLICY "returns_policy_delete" ON "returns" FOR DELETE USING (true);

-- RLS pour cashRegister
ALTER TABLE "cashRegister" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "cashRegister_policy_select" ON "cashRegister";
CREATE POLICY "cashRegister_policy_select" ON "cashRegister" FOR SELECT USING (true);
DROP POLICY IF EXISTS "cashRegister_policy_insert" ON "cashRegister";
CREATE POLICY "cashRegister_policy_insert" ON "cashRegister" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "cashRegister_policy_update" ON "cashRegister";
CREATE POLICY "cashRegister_policy_update" ON "cashRegister" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "cashRegister_policy_delete" ON "cashRegister";
CREATE POLICY "cashRegister_policy_delete" ON "cashRegister" FOR DELETE USING (true);

-- RLS pour auditLog
ALTER TABLE "auditLog" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "auditLog_policy_select" ON "auditLog";
CREATE POLICY "auditLog_policy_select" ON "auditLog" FOR SELECT USING (true);
DROP POLICY IF EXISTS "auditLog_policy_insert" ON "auditLog";
CREATE POLICY "auditLog_policy_insert" ON "auditLog" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "auditLog_policy_update" ON "auditLog";
CREATE POLICY "auditLog_policy_update" ON "auditLog" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "auditLog_policy_delete" ON "auditLog";
CREATE POLICY "auditLog_policy_delete" ON "auditLog" FOR DELETE USING (true);

-- RLS pour app_users
ALTER TABLE "app_users" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "app_users_policy_select" ON "app_users";
CREATE POLICY "app_users_policy_select" ON "app_users" FOR SELECT USING (true);
DROP POLICY IF EXISTS "app_users_policy_insert" ON "app_users";
CREATE POLICY "app_users_policy_insert" ON "app_users" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "app_users_policy_update" ON "app_users";
CREATE POLICY "app_users_policy_update" ON "app_users" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "app_users_policy_delete" ON "app_users";
CREATE POLICY "app_users_policy_delete" ON "app_users" FOR DELETE USING (true);

-- RLS pour settings
ALTER TABLE "settings" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "settings_policy_select" ON "settings";
CREATE POLICY "settings_policy_select" ON "settings" FOR SELECT USING (true);
DROP POLICY IF EXISTS "settings_policy_insert" ON "settings";
CREATE POLICY "settings_policy_insert" ON "settings" FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "settings_policy_update" ON "settings";
CREATE POLICY "settings_policy_update" ON "settings" FOR UPDATE USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS "settings_policy_delete" ON "settings";
CREATE POLICY "settings_policy_delete" ON "settings" FOR DELETE USING (true);

CREATE TABLE IF NOT EXISTS pull_tracking (
  id BIGSERIAL PRIMARY KEY,
  device_id TEXT NOT NULL,
  device_name TEXT,
  pharmacy_name TEXT,
  user_name TEXT,
  pulled_at TIMESTAMPTZ DEFAULT NOW(),
  items_pulled INTEGER DEFAULT 0,
  ip_address TEXT
);

ALTER TABLE pull_tracking ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "allow_insert" ON pull_tracking;
CREATE POLICY "allow_insert" ON pull_tracking FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "allow_select_admin" ON pull_tracking;
CREATE POLICY "allow_select_admin" ON pull_tracking FOR SELECT USING (true);

CREATE TABLE IF NOT EXISTS push_tracking (
  id BIGSERIAL PRIMARY KEY,
  device_id TEXT NOT NULL,
  device_name TEXT,
  pharmacy_name TEXT,
  user_name TEXT,
  pushed_at TIMESTAMPTZ DEFAULT NOW(),
  items_pushed INTEGER DEFAULT 0,
  ip_address TEXT
);

ALTER TABLE push_tracking ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "allow_insert_push" ON push_tracking;
CREATE POLICY "allow_insert_push" ON push_tracking FOR INSERT WITH CHECK (true);
DROP POLICY IF EXISTS "allow_select_admin_push" ON push_tracking;
CREATE POLICY "allow_select_admin_push" ON push_tracking FOR SELECT USING (true);
-- Sans cette colonne, impossible de savoir si "quantité: 2" signifie 2 boîtes ou 2 comprimés
ALTER TABLE "saleItems" ADD COLUMN IF NOT EXISTS "saleMode" TEXT DEFAULT 'box';

-- ═══════════════════════════════════════════════════════════════════════════════
-- MIGRATION v9.3.3 — Alignement complet schéma local ↔ Supabase
-- Exécuter ces ALTER TABLE dans le SQL Editor de Supabase
-- Toutes les commandes sont idempotentes (IF NOT EXISTS)
-- ═══════════════════════════════════════════════════════════════════════════════

-- ── PRODUCTS : Déconditionnement + Contrôle + Fabricant ──
ALTER TABLE products ADD COLUMN IF NOT EXISTS "subUnitsPerBox" INTEGER DEFAULT 1;
ALTER TABLE products ADD COLUMN IF NOT EXISTS "pricePerSubUnit" NUMERIC DEFAULT 0;
ALTER TABLE products ADD COLUMN IF NOT EXISTS "isControlled" BOOLEAN DEFAULT false;
ALTER TABLE products ADD COLUMN IF NOT EXISTS "controlledClass" TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS manufacturer TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS "noticePdfUrl" TEXT;

-- ── SALES : Assurance + Patient + Remise + Retours ──
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "assuranceName" TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "assuranceRef" TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "assuranceAmount" NUMERIC DEFAULT 0;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "paymentDetails" JSONB;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "paidAt" TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "paidDate" TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "paidMethod" TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "returnStatus" TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "lastReturnId" BIGINT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "lastReturnDate" TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "patientName" TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "patientPhone" TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "patientId" BIGINT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS discount NUMERIC DEFAULT 0;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "discountType" TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "prescriptionId" BIGINT;

-- ── SALE_ITEMS : Détails produit embarqués ──
ALTER TABLE "saleItems" ADD COLUMN IF NOT EXISTS "lotNumber" TEXT;
ALTER TABLE "saleItems" ADD COLUMN IF NOT EXISTS "productName" TEXT;
ALTER TABLE "saleItems" ADD COLUMN IF NOT EXISTS dci TEXT;
ALTER TABLE "saleItems" ADD COLUMN IF NOT EXISTS dosage TEXT;
ALTER TABLE "saleItems" ADD COLUMN IF NOT EXISTS "purchasePrice" NUMERIC DEFAULT 0;
ALTER TABLE "saleItems" ADD COLUMN IF NOT EXISTS "requiresPrescription" BOOLEAN DEFAULT false;

-- ── RETURNS : Infos patient + traitement ──
ALTER TABLE returns ADD COLUMN IF NOT EXISTS "patientName" TEXT;
ALTER TABLE returns ADD COLUMN IF NOT EXISTS "processedBy" TEXT;
ALTER TABLE returns ADD COLUMN IF NOT EXISTS "isFullReturn" BOOLEAN DEFAULT false;
ALTER TABLE returns ADD COLUMN IF NOT EXISTS "saleRef" TEXT;
ALTER TABLE returns ADD COLUMN IF NOT EXISTS "patientId" BIGINT;
ALTER TABLE returns ADD COLUMN IF NOT EXISTS "paymentMethod" TEXT;

-- ── MOVEMENTS : Sous-type + références ──
ALTER TABLE movements ADD COLUMN IF NOT EXISTS "subType" TEXT;
ALTER TABLE movements ADD COLUMN IF NOT EXISTS note TEXT;
ALTER TABLE movements ADD COLUMN IF NOT EXISTS reference TEXT;
ALTER TABLE movements ADD COLUMN IF NOT EXISTS "lotNumber" TEXT;

-- ── CASH_REGISTER : Références croisées ──
ALTER TABLE "cashRegister" ADD COLUMN IF NOT EXISTS reference TEXT;
ALTER TABLE "cashRegister" ADD COLUMN IF NOT EXISTS "saleId" BIGINT;
ALTER TABLE "cashRegister" ADD COLUMN IF NOT EXISTS "returnId" BIGINT;
ALTER TABLE "cashRegister" ADD COLUMN IF NOT EXISTS "timestamp" BIGINT;
ALTER TABLE "cashRegister" ADD COLUMN IF NOT EXISTS "sessionId" TEXT;

-- ── AUDIT_LOG : Détails de traçabilité ──
ALTER TABLE "auditLog" ADD COLUMN IF NOT EXISTS action TEXT;
ALTER TABLE "auditLog" ADD COLUMN IF NOT EXISTS entity TEXT;
ALTER TABLE "auditLog" ADD COLUMN IF NOT EXISTS "entityId" BIGINT;
ALTER TABLE "auditLog" ADD COLUMN IF NOT EXISTS details JSONB;
ALTER TABLE "auditLog" ADD COLUMN IF NOT EXISTS "userName" TEXT;

-- ── PURCHASE_ORDERS : Dates de suivi ──
ALTER TABLE "purchaseOrders" ADD COLUMN IF NOT EXISTS "sentAt" TEXT;
ALTER TABLE "purchaseOrders" ADD COLUMN IF NOT EXISTS "cancelledAt" TEXT;
ALTER TABLE "purchaseOrders" ADD COLUMN IF NOT EXISTS "receivedBy" TEXT;
ALTER TABLE "purchaseOrders" ADD COLUMN IF NOT EXISTS notes TEXT;

-- ── SUPPLIERS : Évaluation + contact détaillé ──
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS rating NUMERIC DEFAULT 0;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS "contactName" TEXT;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS "contactPhone" TEXT;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS "contactEmail" TEXT;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS "leadTime" INTEGER DEFAULT 7;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS notes TEXT;

-- ── PATIENTS : Infos médicales complètes ──
ALTER TABLE patients ADD COLUMN IF NOT EXISTS "createdAt" BIGINT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS "creditLimit" NUMERIC DEFAULT 0;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS notes TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS insurance TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS "insuranceNumber" TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS "bloodType" TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS "emergencyContact" TEXT;

-- ── PRESCRIPTIONS : Détails complets ──
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS notes TEXT;
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS "patientName" TEXT;
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS "dispensedAt" TEXT;
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS "dispensedBy" TEXT;
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS "saleId" BIGINT;
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS "archiveDate" TEXT;
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS "doctorEstablishment" TEXT;
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS "doctorOrderNumber" TEXT;
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS "doctorSpecialty" TEXT;
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS "photoData" TEXT;
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS "renewCount" INTEGER DEFAULT 0;
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS "renewUsed" INTEGER DEFAULT 0;
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS renewable BOOLEAN DEFAULT false;
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS "validatedAt" TEXT;
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS "validatedBy" TEXT;
ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS "validityDate" TEXT;

ALTER PUBLICATION supabase_realtime ADD TABLE products, stock, sales, "saleItems", settings, app_users, patients, returns, "cashRegister", movements, lots, suppliers, "purchaseOrders", prescriptions, "auditLog", alerts;

-- ═══════════════════════════════════════════════════════════════════════════════
-- MIGRATION v9.3.5 — Audit complet : TOUTES les colonnes locales → Supabase
-- ═══════════════════════════════════════════════════════════════════════════════

-- ── PATIENTS : colonnes manquantes ──
ALTER TABLE patients ADD COLUMN IF NOT EXISTS "createdAt" TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS "creditLimit" NUMERIC DEFAULT 0;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS notes TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS note TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS insurance TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS "insuranceNumber" TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS "bloodType" TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS "emergencyContact" TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS gender TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'active';
ALTER TABLE patients ADD COLUMN IF NOT EXISTS "medicalHistory" JSONB;

-- ── PATIENTS : correction type updatedAt (BIGINT → TEXT pour accepter ISO dates) ──
ALTER TABLE patients ALTER COLUMN "updatedAt" TYPE TEXT USING "updatedAt"::TEXT;

-- ── CASHREGISTER : colonnes manquantes ──
ALTER TABLE "cashRegister" ADD COLUMN IF NOT EXISTS "closedByRole" TEXT;
ALTER TABLE "cashRegister" ADD COLUMN IF NOT EXISTS reference TEXT;
ALTER TABLE "cashRegister" ADD COLUMN IF NOT EXISTS "saleId" BIGINT;
ALTER TABLE "cashRegister" ADD COLUMN IF NOT EXISTS "returnId" BIGINT;
ALTER TABLE "cashRegister" ADD COLUMN IF NOT EXISTS "refundAmount" NUMERIC DEFAULT 0;

-- ── SALES : colonnes manquantes ──
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "paymentDetails" JSONB;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "assuranceName" TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "assuranceRef" TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "assuranceAmount" NUMERIC DEFAULT 0;

-- ── SALEITEMS : colonnes manquantes ──
ALTER TABLE "saleItems" ADD COLUMN IF NOT EXISTS "lotNumber" TEXT;
ALTER TABLE "saleItems" ADD COLUMN IF NOT EXISTS "saleMode" TEXT DEFAULT 'box';

-- ── MOVEMENTS : colonnes manquantes ──
ALTER TABLE movements ADD COLUMN IF NOT EXISTS "subType" TEXT;
ALTER TABLE movements ADD COLUMN IF NOT EXISTS reference TEXT;
ALTER TABLE movements ADD COLUMN IF NOT EXISTS "lotNumber" TEXT;

-- ── RETURNS : correction type updatedAt ──
ALTER TABLE returns ALTER COLUMN "updatedAt" TYPE TEXT USING "updatedAt"::TEXT;

-- ── CASHREGISTER : correction type updatedAt ──
ALTER TABLE "cashRegister" ALTER COLUMN "updatedAt" TYPE TEXT USING "updatedAt"::TEXT;

-- ═══════════════════════════════════════════════════════════════════════════════
-- FIN MIGRATION v9.3.5
-- ═══════════════════════════════════════════════════════════════════════════════

-- ═══════════════════════════════════════════════════════════════════════════════
-- GRANTS EXPLICITES — Requis par Supabase à partir du 30 octobre 2026
-- Sans ces GRANT, l'API REST (supabase-js) ne pourra plus accéder aux tables.
-- ═══════════════════════════════════════════════════════════════════════════════

GRANT SELECT, INSERT, UPDATE, DELETE ON products TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON lots TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON stock TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON movements TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON suppliers TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON "purchaseOrders" TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON sales TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON "saleItems" TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON patients TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON prescriptions TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON alerts TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON "cashRegister" TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON "auditLog" TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON settings TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON app_users TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON returns TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON push_tracking TO anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON pull_tracking TO anon, authenticated, service_role;

-- Séquences (auto-increment)
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated, service_role;
ALTER TABLE patients ALTER COLUMN "createdAt" TYPE TEXT USING "createdAt"::TEXT;

-- ═══════════════════════════════════════════════════════════════════════════════
-- FIN — Après exécution, vider le cache : localStorage.removeItem('pharma_bad_columns');
-- ═══════════════════════════════════════════════════════════════════════════════

-- ═══════════════════════════════════════════════════════════════════════════════
-- MIGRATION v9.4.0 — Double traçabilité Vendeur/Préparateur + colonnes manquantes
-- Exécuter dans le SQL Editor de Supabase
-- ═══════════════════════════════════════════════════════════════════════════════

-- ── SALES : Double traçabilité vendeur/préparateur ──
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "preparerId" BIGINT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "preparerName" TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "sellerName" TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "prescriptionRef" TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "doctorName" TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "mmPhone" TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "creditDueDate" TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "cashReceived" NUMERIC;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "itemCount" INTEGER DEFAULT 0;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "insuranceDetails" JSONB;

-- ── SALEITEMS : colonnes produit embarquées ──
ALTER TABLE "saleItems" ADD COLUMN IF NOT EXISTS dci TEXT;
ALTER TABLE "saleItems" ADD COLUMN IF NOT EXISTS dosage TEXT;
ALTER TABLE "saleItems" ADD COLUMN IF NOT EXISTS "requiresPrescription" BOOLEAN DEFAULT false;

-- 1. Ajouter la colonne 'shift' à la table des utilisateurs
ALTER TABLE app_users
ADD COLUMN IF NOT EXISTS shift TEXT DEFAULT NULL;

-- 2. Ajouter la colonne 'data' à la table des paramètres
ALTER TABLE settings
ADD COLUMN IF NOT EXISTS data JSONB DEFAULT NULL;

-- 3. Corriger le type de entityId dans auditLog (bigint → text)
ALTER TABLE "auditLog"
ALTER COLUMN "entityId" TYPE TEXT USING "entityId"::TEXT;

-- ═══════════════════════════════════════════════
-- TABLE : shifts — Gestion des équipes OrdiveX
-- ═══════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.shifts (
  id          TEXT PRIMARY KEY,
  type        TEXT,                    -- 'matin', 'soir', 'nuit'
  "managerName" TEXT,
  "managerId"   TEXT,
  members     JSONB DEFAULT '[]',     -- tableau d'IDs utilisateurs
  note        TEXT DEFAULT '',
  status      TEXT DEFAULT 'open',    -- 'open' ou 'closed'
  "openedAt"  BIGINT,                 -- timestamp ms
  "closedAt"  BIGINT,                 -- timestamp ms (null si ouvert)
  date        TEXT,                   -- ISO date string
  "updatedAt" BIGINT DEFAULT 0       -- requis pour la sync delta OrdiveX
);

-- Index pour les requêtes de sync delta (performance)
CREATE INDEX IF NOT EXISTS idx_shifts_updated ON public.shifts ("updatedAt");
CREATE INDEX IF NOT EXISTS idx_shifts_status ON public.shifts (status);
CREATE INDEX IF NOT EXISTS idx_shifts_date ON public.shifts (date);

-- Politique RLS : accès total pour les clés anon/service (comme les autres tables OrdiveX)
ALTER TABLE public.shifts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "shifts_full_access" ON public.shifts;
CREATE POLICY "shifts_full_access" ON public.shifts
  FOR ALL
  USING (true)
  WITH CHECK (true);
-- ═══════════════════════════════════════════════════════════════════════════════
-- IMPORTANT : Après exécution de cette migration, VIDER le cache navigateur :
-- Dans la console du navigateur : localStorage.removeItem('pharma_bad_columns');
-- Puis recharger la page (Ctrl+Shift+R)
-- ═══════════════════════════════════════════════════════════════════════════════
ALTER TABLE products ADD COLUMN IF NOT EXISTS "productType" TEXT DEFAULT 'generic';
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "assuranceName" TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "assuranceRef" TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS "assuranceAmount" NUMERIC DEFAULT 0;


-- ============================================================
-- OrdiveX v9.7.84 — Nouveau module Assurances & Tiers Payant
-- Exécuter dans : Supabase → SQL Editor → New Query
-- ✅ CREATE TABLE IF NOT EXISTS = aucune perte de données
-- ✅ RLS activé selon le pattern des autres tables
-- ============================================================
-- ──────────────────────────────────────────────────────────
-- TABLE 1 : insurances
-- Entité assurance (organisme, conditions, couverture %)
-- ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.insurances (
  id                BIGINT PRIMARY KEY,
  name              TEXT NOT NULL,           -- Nom de l'assurance / organisme
  code              TEXT,                    -- Code interne
  contact           TEXT,                    -- Nom du contact
  phone             TEXT,                    -- Téléphone
  email             TEXT,                    -- Email
  address           TEXT,                    -- Adresse postale
  referent          TEXT,                    -- Personne de référence
  conditions        TEXT,                    -- Conditions de prise en charge
  coveragePercent   NUMERIC(5,2) DEFAULT 0,  -- % de couverture (0-100)
  paymentMode       TEXT DEFAULT 'invoice',  -- 'invoice' | 'direct'
  status            TEXT DEFAULT 'active',   -- 'active' | 'inactive'
  observations      TEXT,
  createdAt         BIGINT,
  updatedAt         BIGINT,
  _synced           BOOLEAN DEFAULT TRUE
);
-- Index pour accélérer les recherches fréquentes
CREATE INDEX IF NOT EXISTS idx_insurances_status    ON public.insurances (status);
CREATE INDEX IF NOT EXISTS idx_insurances_name      ON public.insurances (name);
CREATE INDEX IF NOT EXISTS idx_insurances_updatedat ON public.insurances (updatedAt);
-- Row Level Security
ALTER TABLE public.insurances ENABLE ROW LEVEL SECURITY;
-- Politique : accès complet aux utilisateurs authentifiés
DROP POLICY IF EXISTS "insurances_all" ON public.insurances;
CREATE POLICY "insurances_all" ON public.insurances
  FOR ALL USING (auth.role() = 'authenticated');
-- ──────────────────────────────────────────────────────────
-- TABLE 2 : insurancePayments
-- Règlements reçus d'une assurance (paiements tiers payant)
-- ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public."insurancePayments" (
  id              BIGINT PRIMARY KEY,
  insuranceId     BIGINT REFERENCES public.insurances(id) ON DELETE SET NULL,
  amount          NUMERIC(15,2) DEFAULT 0,  -- Montant du règlement
  paymentMethod   TEXT DEFAULT 'transfer',  -- 'cash' | 'transfer' | 'orange_money' | 'mtn_momo'
  reference       TEXT,                     -- Référence virement / chèque
  observations    TEXT,
  userId          BIGINT,                   -- Utilisateur ayant enregistré le règlement
  date            TEXT,                     -- Date au format YYYY-MM-DD
  timestamp       BIGINT,                   -- Timestamp précis (ms)
  createdAt       BIGINT,
  updatedAt       BIGINT,
  _synced         BOOLEAN DEFAULT TRUE
);
-- Index
CREATE INDEX IF NOT EXISTS idx_inspaym_insuranceid  ON public."insurancePayments" (insuranceId);
CREATE INDEX IF NOT EXISTS idx_inspaym_date         ON public."insurancePayments" (date);
CREATE INDEX IF NOT EXISTS idx_inspaym_updatedat    ON public."insurancePayments" (updatedAt);
-- Row Level Security
ALTER TABLE public."insurancePayments" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "insurancePayments_all" ON public."insurancePayments";
CREATE POLICY "insurancePayments_all" ON public."insurancePayments"
  FOR ALL USING (auth.role() = 'authenticated');
-- ──────────────────────────────────────────────────────────
-- Colonnes insuranceId dans les tables existantes
-- (pour les ventes en tiers payant)
-- ──────────────────────────────────────────────────────────
ALTER TABLE IF EXISTS public.sales
  ADD COLUMN IF NOT EXISTS insuranceId          BIGINT,
  ADD COLUMN IF NOT EXISTS insurancePaidAmount  NUMERIC(15,2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS assuranceAmount      NUMERIC(15,2) DEFAULT 0;
ALTER TABLE IF EXISTS public.patients
  ADD COLUMN IF NOT EXISTS assurances JSONB;   -- tableau des assurances liées
-- ──────────────────────────────────────────────────────────
-- Vérification : lister les nouvelles tables
-- ──────────────────────────────────────────────────────────
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'public'
  AND table_name IN ('insurances', 'insurancePayments')
ORDER BY table_name;

-- PARTIE 2/3 — supabase_nouvelle_pharmacie_complements.sql
-- ═══════════════════════════════════════════════════════════════════════════════
-- OrdiveX — Compléments schéma pour une NOUVELLE pharmacie
--
-- À exécuter UNE SEULE FOIS, JUSTE APRÈS supabase_schema.sql (dans cet ordre),
-- sur un projet Supabase tout neuf. Idempotent (IF NOT EXISTS partout) : sûr
-- à ré-exécuter sans danger si besoin.
--
-- Contexte : supabase_schema.sql couvre déjà la quasi-totalité des tables que
-- l'app synchronise (voir js/db.js, storesToSync/storesToPull), SAUF les
-- écarts identifiés en comparant précisément son contenu au code applicatif
-- actuel :
--   1. La table "prep_transfers" (file de préparation → caisse) n'existe pas
--      du tout dans supabase_schema.sql.
--   2. "invoices" dans supabase_schema.sql n'a pas les colonnes subtotal et
--      tvaAmount, que js/pages/invoices.js écrit pourtant à chaque facture.
--   3. "saleItems" dans supabase_schema.sql n'a pas la colonne lotNumber, dont
--      annulerVente() et le traitement des retours ont besoin pour recréditer
--      le BON lot en stock (pas juste le total global).
--   4. "invoices" n'a pas les colonnes paid/paidDate (statut de paiement
--      fournisseur) et "cashRegister" n'a pas la colonne category
--      (catégorisation des mouvements de caisse manuels) — ajoutées en
--      octobre 2026. Sans elles, ces deux fonctionnalités marchent sur un
--      seul appareil mais ne se synchronisent jamais entre postes ni vers le
--      cloud (le champ est silencieusement ignoré par la synchro).
--   5. "app_users" n'a pas les colonnes termsAccepted/termsAcceptedAt
--      (acceptation des Conditions d'Utilisation, posée automatiquement à
--      la création de tout compte depuis octobre 2026) — même conséquence
--      sans elles : jamais synchronisé entre postes ni vers le cloud.
--   6. "sales" n'a JAMAIS eu creditStatus, paidAt, paidDate, paidMethod,
--      preparerId, preparerName, insuranceId, assuranceName, assuranceRef,
--      assuranceAmount, insurancePaidAmount, paymentDetails — pourtant
--      écrites à chaque vente et à chaque règlement de dette (POS,
--      Historique Ventes, Dossier Patient, Assurances & Tiers Payant).
--      CONSÉQUENCE GRAVE sans elles : un règlement de dette se fait
--      normalement sur le moment, mais réapparaît comme "en cours" après
--      fermeture/réouverture de l'app ou sur un autre appareil (le champ
--      ne quitte jamais l'appareil d'origine, un pull ultérieur re-télécharge
--      la version toujours non-réglée restée sur Supabase et écrase la
--      version locale correctement réglée). Voir aussi le script dédié
--      ajout_colonnes_sales_dettes_assurance.sql (pharmacies déjà en place),
--      qui explique l'étape "Réparer l'envoi Cloud" obligatoire en plus de
--      ce script SQL.
--   7. La table "stockValueSnapshots" (historique de la valeur du stock,
--      v9.13.0) n'existe pas du tout dans supabase_schema.sql — ajoutée en
--      novembre 2026. Voir aussi le script dédié
--      creer_table_stock_value_snapshots.sql (pharmacies déjà en place).
--   8. "sales" n'a pas amountPaid/lastPaymentAt/lastPaymentMethod (paiement
--      partiel sur une dette crédit/assurance) et "patients" n'a pas
--      deletedAt/deletedBy (suppression douce d'un patient — son historique
--      d'achat reste intact) — ajoutées en novembre 2026. Voir aussi le
--      script dédié ajout_paiement_partiel_et_suppression_patient.sql
--      (pharmacies déjà en place).
-- ═══════════════════════════════════════════════════════════════════════════════

-- ───────────────────────────────────────────────────────────────
-- 1. TABLE : prep_transfers — File de préparation → Caisse
-- ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "prep_transfers" (
  id              BIGINT PRIMARY KEY,
  items           JSONB,
  "patientId"     BIGINT,
  "patientName"   TEXT,
  rx              JSONB,
  "preparerId"    BIGINT,
  "preparerName"  TEXT,
  "deviceId"      TEXT,
  "itemCount"     INTEGER DEFAULT 0,
  total           NUMERIC DEFAULT 0,
  status          TEXT DEFAULT 'pending', -- 'pending' | 'claimed' | 'completed' | 'cancelled'
  "claimedBy"     BIGINT,
  "claimedByName" TEXT,
  "claimedAt"     BIGINT,
  "completedAt"   BIGINT,
  "createdAt"     BIGINT,
  "updatedAt"     BIGINT
);

ALTER TABLE "prep_transfers" ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "prep_transfers_policy_select" ON "prep_transfers";
DROP POLICY IF EXISTS "prep_transfers_policy_insert" ON "prep_transfers";
DROP POLICY IF EXISTS "prep_transfers_policy_update" ON "prep_transfers";
DROP POLICY IF EXISTS "prep_transfers_policy_delete" ON "prep_transfers";

CREATE POLICY "prep_transfers_policy_select" ON "prep_transfers" FOR SELECT USING (true);
CREATE POLICY "prep_transfers_policy_insert" ON "prep_transfers" FOR INSERT WITH CHECK (true);
CREATE POLICY "prep_transfers_policy_update" ON "prep_transfers" FOR UPDATE USING (true) WITH CHECK (true);
CREATE POLICY "prep_transfers_policy_delete" ON "prep_transfers" FOR DELETE USING (true);

GRANT SELECT, INSERT, UPDATE, DELETE ON "prep_transfers" TO anon, authenticated, service_role;

DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE "prep_transfers";
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- ───────────────────────────────────────────────────────────────
-- 2. TABLE : invoices — colonnes manquantes dans supabase_schema.sql
-- ───────────────────────────────────────────────────────────────
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS subtotal NUMERIC(15,2) DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS "tvaAmount" NUMERIC(15,2) DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS _synced BOOLEAN DEFAULT TRUE;

-- ───────────────────────────────────────────────────────────────
-- 3. TABLE : saleItems — colonne manquante dans supabase_schema.sql
-- ───────────────────────────────────────────────────────────────
ALTER TABLE "saleItems" ADD COLUMN IF NOT EXISTS "lotNumber" TEXT;

-- ───────────────────────────────────────────────────────────────
-- 4. TABLE : invoices (statut de paiement) + cashRegister (catégorie)
-- ───────────────────────────────────────────────────────────────
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS paid BOOLEAN DEFAULT FALSE;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS "paidDate" TEXT;
ALTER TABLE "cashRegister" ADD COLUMN IF NOT EXISTS category TEXT;

-- ───────────────────────────────────────────────────────────────
-- 4b. TABLE : cashRegister — détail des mouvements manuels (9.13.17)
-- ───────────────────────────────────────────────────────────────
-- La Caisse, le module RH, le POS, les Dossiers Patients et les Assurances
-- écrivent ces champs à chaque mouvement de caisse. Sans ces colonnes, la
-- synchronisation les supprimait silencieusement : une sortie de caisse
-- arrivait sur les autres postes sans sa catégorie, sans son libellé et sans
-- l'employé concerné. Voir migration_caisse_colonnes_9_13_17.sql pour les
-- pharmacies déjà en service.
ALTER TABLE "cashRegister" ADD COLUMN IF NOT EXISTS "subCategory" TEXT;
ALTER TABLE "cashRegister" ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE "cashRegister" ADD COLUMN IF NOT EXISTS "employeeId" BIGINT;
ALTER TABLE "cashRegister" ADD COLUMN IF NOT EXISTS "createdAt" BIGINT;

-- ───────────────────────────────────────────────────────────────
-- 5. TABLE : app_users — acceptation des Conditions d'Utilisation
-- ───────────────────────────────────────────────────────────────
ALTER TABLE "app_users" ADD COLUMN IF NOT EXISTS "termsAccepted" BOOLEAN DEFAULT FALSE;
ALTER TABLE "app_users" ADD COLUMN IF NOT EXISTS "termsAcceptedAt" BIGINT;

-- ───────────────────────────────────────────────────────────────
-- 6. TABLE : sales — colonnes de reglement de dette + assurance (CRITIQUE)
-- ───────────────────────────────────────────────────────────────
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS "creditStatus" TEXT;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS "paidAt" BIGINT;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS "paidDate" TEXT;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS "paidMethod" TEXT;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS "preparerId" BIGINT;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS "preparerName" TEXT;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS "insuranceId" BIGINT;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS "assuranceName" TEXT;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS "assuranceRef" TEXT;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS "assuranceAmount" NUMERIC;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS "insurancePaidAmount" NUMERIC;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS "paymentDetails" JSONB;

-- ───────────────────────────────────────────────────────────────
-- 7. TABLE : stockValueSnapshots — Historique de la valeur du stock
-- ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS "stockValueSnapshots" (
  id              BIGINT PRIMARY KEY,
  date            TEXT NOT NULL,
  "purchaseValue" NUMERIC(15,2) DEFAULT 0,
  "saleValue"     NUMERIC(15,2) DEFAULT 0,
  "productCount"  BIGINT DEFAULT 0,
  "updatedAt"     BIGINT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_stockvaluesnapshots_date ON "stockValueSnapshots" (date);
CREATE INDEX IF NOT EXISTS idx_stockvaluesnapshots_updatedat ON "stockValueSnapshots" ("updatedAt");

ALTER TABLE "stockValueSnapshots" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "stockValueSnapshots_all" ON "stockValueSnapshots";
CREATE POLICY "stockValueSnapshots_all" ON "stockValueSnapshots" FOR ALL USING (auth.role() = 'authenticated');

GRANT SELECT, INSERT, UPDATE, DELETE ON "stockValueSnapshots" TO anon, authenticated, service_role;

-- ───────────────────────────────────────────────────────────────
-- 8. TABLE : sales (paiement partiel) + patients (suppression douce)
-- ───────────────────────────────────────────────────────────────
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS "amountPaid" NUMERIC(15,2) DEFAULT 0;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS "lastPaymentAt" BIGINT;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS "lastPaymentMethod" TEXT;
ALTER TABLE public.patients ADD COLUMN IF NOT EXISTS "deletedAt" BIGINT;
ALTER TABLE public.patients ADD COLUMN IF NOT EXISTS "deletedBy" BIGINT;

-- ───────────────────────────────────────────────────────────────
-- Vérification finale
-- ───────────────────────────────────────────────────────────────
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'public' AND table_name = 'prep_transfers';

SELECT table_name FROM information_schema.tables
WHERE table_schema = 'public' AND table_name = 'stockValueSnapshots';

SELECT table_name, column_name, data_type FROM information_schema.columns
WHERE table_schema = 'public'
  AND ((table_name = 'invoices' AND column_name IN ('subtotal', 'tvaAmount', '_synced', 'paid', 'paidDate'))
    OR (table_name = 'saleItems' AND column_name = 'lotNumber')
    OR (table_name = 'cashRegister' AND column_name = 'category')
    OR (table_name = 'app_users' AND column_name IN ('termsAccepted', 'termsAcceptedAt'))
    OR (table_name = 'sales' AND column_name IN ('creditStatus', 'paidAt', 'paidDate', 'paidMethod',
        'preparerId', 'preparerName', 'insuranceId', 'assuranceName', 'assuranceRef',
        'assuranceAmount', 'insurancePaidAmount', 'paymentDetails',
        'amountPaid', 'lastPaymentAt', 'lastPaymentMethod'))
    OR (table_name = 'patients' AND column_name IN ('deletedAt', 'deletedBy')))
ORDER BY table_name, column_name;

-- Certains projets ne donnent aucun droit implicite au rôle authenticated.
-- Les restrictions de la partie 3 prennent effet dans la même transaction.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.invoices, public.shifts,
  public.insurances, public."insurancePayments" TO authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon;

-- PARTIE 3/3 — Registre de postes (inerte, non activé) et schéma stock 9.13.8-9.13.12
--
-- Décision du 20/12/2026 : aucun poste ne doit jamais être bloqué, sur
-- aucune pharmacie, neuve ou existante. Le registre de postes
-- (ordivex_private.terminals) et la fonction de diagnostic sont créés, mais
-- AUCUNE politique restrictive n'est appliquée aux tables métier : enforced
-- reste toujours false, et le client (js/db.js, _checkSyncAccess) n'interroge
-- de toute façon plus ce statut pour bloquer quoi que ce soit.
--
-- ordivex_employee_login (connexion employé serveur) n'est PAS installée : le
-- client ne l'appelle que si elle existe (js/db.js gère PGRST202 sur
-- ordivex_terminal_status et retombe sur la session locale).
--
-- ordivex_stock_apply (RPC de synchro atomique du stock) est en revanche
-- INDISPENSABLE, contrairement à ce que supposait la version du 20/12/2026 de
-- ce script. Le client ne vérifie PAS son existence : StockLedger.commit
-- empile systématiquement une opération 'stock_pending' et tamponne les lignes
-- avec _stockOp, ce qui les exclut du push REST générique (js/db.js,
-- storesToSync) ; StockSync.flush appelle alors la fonction sans garde
-- (js/stock-sync.js) et son erreur n'est pas rattrapée (js/db.js, appel juste
-- après _checkSyncAccess). Sans la fonction, la PREMIÈRE réception ou vente
-- interrompt TOUTE la synchronisation de la pharmacie — stock, mais aussi
-- ventes, patients et caisse — et les opérations restent bloquées en file.
-- Vérifié le 23/12/2026 en rejouant la file contre un projet sans la fonction.
-- C'est ce que rappelle aussi supabase_desactiver_controle_poste.sql pour les
-- pharmacies existantes, où la fonction est explicitement conservée.
--
-- Elle est donc installée ici, mais ordivex_private.terminal_allowed() renvoie
-- true en permanence : ni son contrôle interne ("Poste non autorisé") ni la
-- politique ordivex_receipt ne peuvent bloquer un poste. Tout le reste de la
-- fonction (atomicité, contrôle des soldes, des lots et de l'historique) est
-- conservé intact. Voir migration_acces_9_13_8.sql,
-- activation_acces_9_13_8.sql, migration_stock_9_13_8.sql et
-- migration_connexion_employes_9_13_9.sql si ce modèle doit être réactivé un
-- jour — il faudra alors aussi rétablir le contrôle côté client.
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

-- Forme permissive volontaire (voir l'en-tête de cette partie) : aucun poste
-- n'est bloqué, y compris par le contrôle interne de ordivex_stock_apply.
-- Forme restrictive d'origine, à rétablir si le modèle est réactivé :
--   SELECT EXISTS (SELECT 1 FROM ordivex_private.terminals
--     WHERE user_id = (SELECT auth.uid()) AND enabled);
CREATE OR REPLACE FUNCTION ordivex_private.terminal_allowed()
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $allowed$ SELECT true $allowed$;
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

-- Tables et colonnes nécessaires aux fonctionnalités de stock 9.13.8-9.13.12
-- (inventaires physiques, lots, mouvements détaillés, réconciliation) — même
-- modèle d'accès ouvert que le reste du schéma (RLS avec politique
-- permissive, sans filtre par poste).
CREATE TABLE IF NOT EXISTS public.inventories (
  id bigint PRIMARY KEY, date text, "userId" bigint, status text, notes text,
  "updatedAt" bigint, "createdAt" bigint,
  datetime text, type text, scope text, "productsCount" integer,
  "gapsCount" integer, "gapsValue" numeric, items jsonb
);
ALTER TABLE public.inventories ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "inventories_policy_all" ON public.inventories;
CREATE POLICY "inventories_policy_all" ON public.inventories FOR ALL USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON public.inventories TO authenticated;

CREATE TABLE IF NOT EXISTS public."inventoryAdjustments" (
  id bigint PRIMARY KEY, "inventoryId" bigint, "productId" bigint, "lotId" bigint,
  "expectedQty" integer, "countedQty" integer, difference integer, date text,
  "userId" bigint, notes text, "updatedAt" bigint, "createdAt" bigint,
  "time" text, "oldQty" integer, "newQty" integer, gap integer, reason text
);
ALTER TABLE public."inventoryAdjustments" ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "inventoryAdjustments_policy_all" ON public."inventoryAdjustments";
CREATE POLICY "inventoryAdjustments_policy_all" ON public."inventoryAdjustments" FOR ALL USING (true) WITH CHECK (true);
GRANT SELECT, INSERT, UPDATE, DELETE ON public."inventoryAdjustments" TO authenticated;

ALTER TABLE public.stock
  ADD COLUMN IF NOT EXISTS "lastMovementId" bigint;

ALTER TABLE public.movements
  ADD COLUMN IF NOT EXISTS "stockBefore" integer,
  ADD COLUMN IF NOT EXISTS "previousMovementId" bigint,
  ADD COLUMN IF NOT EXISTS "stockAfter" integer,
  ADD COLUMN IF NOT EXISTS "subType" text,
  ADD COLUMN IF NOT EXISTS "lotNumber" text,
  ADD COLUMN IF NOT EXISTS reference text,
  ADD COLUMN IF NOT EXISTS note text,
  ADD COLUMN IF NOT EXISTS "invoiceRef" text;

ALTER TABLE public.lots
  ADD COLUMN IF NOT EXISTS "invoiceId" bigint,
  ADD COLUMN IF NOT EXISTS "invoiceRef" text,
  ADD COLUMN IF NOT EXISTS location text,
  ADD COLUMN IF NOT EXISTS "initialQuantity" integer,
  ADD COLUMN IF NOT EXISTS "purchasePrice" numeric,
  ADD COLUMN IF NOT EXISTS "salePrice" numeric;

ALTER TABLE public."saleItems"
  ADD COLUMN IF NOT EXISTS "lotAllocations" jsonb,
  ADD COLUMN IF NOT EXISTS "stockUnitFactor" integer,
  ADD COLUMN IF NOT EXISTS "saleMode" text,
  ADD COLUMN IF NOT EXISTS "lotNumber" text;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS "paymentDetails" jsonb;

CREATE UNIQUE INDEX IF NOT EXISTS ordivex_stock_product ON public.stock ("productId");
CREATE INDEX IF NOT EXISTS ordivex_lots_product ON public.lots ("productId");

-- RPC de synchro atomique du stock, reprise telle quelle de
-- migration_stock_9_13_8.sql, SANS son bloc de garde qui exigeait les
-- politiques RESTRICTIVE (ordivex_stock_insert / ordivex_stock_update) : ces
-- politiques ne sont pas appliquées ici et aucun poste n'est filtré.
CREATE TABLE IF NOT EXISTS ordivex_private.stock_operations (
  id text PRIMARY KEY,
  digest bytea NOT NULL,
  receipt jsonb NOT NULL,
  committed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
REVOKE ALL ON ordivex_private.stock_operations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON ordivex_private.stock_operations TO authenticated;
ALTER TABLE ordivex_private.stock_operations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ordivex_receipt ON ordivex_private.stock_operations;
CREATE POLICY ordivex_receipt ON ordivex_private.stock_operations FOR ALL TO authenticated
  USING ((SELECT ordivex_private.terminal_allowed()))
  WITH CHECK ((SELECT ordivex_private.terminal_allowed()) AND current_setting('ordivex.stock_apply',true) = 'on');

-- Les droits et politiques des tables métier s'appliquent à l'appelant.
-- Une transaction PostgreSQL par pièce, y compris ses lots et ses mouvements.
CREATE OR REPLACE FUNCTION public.ordivex_stock_apply(p_op jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, pg_temp
AS $stock$
DECLARE
  op_id text := p_op->>'id';
  fingerprint bytea := sha256(convert_to(p_op::text, 'UTF8'));
  prior ordivex_private.stock_operations%ROWTYPE;
  changes jsonb := p_op->'changes';
  change jsonb;
  item jsonb;
  base jsonb;
  old_row jsonb;
  receipt jsonb := '[]';
  relation_name text;
  fields text;
  affected integer;
  pid bigint;
  product_ids bigint[];
  head bigint;
  expected_head bigint;
  balance integer;
  expected integer;
  n integer;
  delta integer;
  revision bigint;
  previous public.movements%ROWTYPE;
  line public.stock%ROWTYPE;
  m jsonb;
  patches jsonb := '{}';
  current_lot public.lots%ROWTYPE;
  total bigint;
  lot_count bigint;
BEGIN
  IF NOT ordivex_private.terminal_allowed() THEN
    RAISE EXCEPTION 'Poste non autorisé' USING ERRCODE = '42501';
  END IF;
  IF op_id IS NULL OR op_id !~ '^[0-9a-f]{32}$' OR jsonb_typeof(changes) IS DISTINCT FROM 'array'
     OR jsonb_array_length(changes) = 0 THEN
    RAISE EXCEPTION 'Opération de stock invalide';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(op_id, 1977));
  SELECT * INTO prior FROM ordivex_private.stock_operations WHERE id = op_id;
  IF FOUND THEN
    IF prior.digest <> fingerprint THEN RAISE EXCEPTION 'Identifiant réutilisé avec un contenu différent'; END IF;
    RETURN prior.receipt;
  END IF;

  -- Même ordre pour tous les paniers, même lorsque les lignes arrivent en sens inverse.
  SELECT array_agg(DISTINCT product_id ORDER BY product_id) INTO product_ids
  FROM (
    SELECT CASE WHEN c->>'table' = 'products' THEN (c->'row'->>'id')::bigint
                ELSE (c->'row'->>'productId')::bigint END AS product_id
    FROM jsonb_array_elements(changes) c
  ) ids WHERE product_id IS NOT NULL;
  IF product_ids IS NULL THEN
    -- Un inventaire sans correction ne touche aucun article. Accepter
    -- uniquement la création de cette pièce, sans autre écriture ni solde.
    IF jsonb_array_length(changes) <> 1 OR changes->0->>'table' IS DISTINCT FROM 'inventories'
       OR changes->0->'base' IS DISTINCT FROM 'null'::jsonb
       OR coalesce(changes->0->'row'->>'status','') NOT IN ('validated_only','validated_adjusted')
       OR jsonb_typeof(changes->0->'row'->'items') IS DISTINCT FROM 'array'
       OR coalesce(p_op->'absolute','[]'::jsonb) <> '[]'::jsonb
    THEN RAISE EXCEPTION 'Produit absent'; END IF;
    product_ids := ARRAY[]::bigint[];
  END IF;
  -- Limité à la transaction courante. Une erreur annule aussi ce réglage.
  PERFORM set_config('ordivex.stock_apply', 'on', true);
  FOREACH pid IN ARRAY product_ids LOOP
    PERFORM pg_advisory_xact_lock(pid);
    SELECT * INTO line FROM public.stock WHERE "productId" = pid FOR UPDATE;
    IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = pid) AND
       (line.id IS NOT NULL OR EXISTS (SELECT 1 FROM public.lots WHERE "productId" = pid)) THEN
      RAISE EXCEPTION 'Stock sans fiche à rapprocher avant création (%)', pid;
    END IF;
    SELECT c INTO change FROM jsonb_array_elements(changes) c
      WHERE c->>'table' = 'stock' AND (c->'row'->>'productId')::bigint = pid;
    IF NOT FOUND THEN
      IF EXISTS (SELECT 1 FROM jsonb_array_elements(changes) c WHERE c->>'table' = 'movements'
                 AND (c->'row'->>'productId')::bigint = pid AND (c->'row'->>'quantity')::int <> 0)
      THEN RAISE EXCEPTION 'Mouvement sans stock'; END IF;
      CONTINUE;
    END IF;
    base := change->'base';
    item := change->'row';
    IF line.id IS DISTINCT FROM (CASE WHEN base = 'null'::jsonb THEN NULL::bigint ELSE (item->>'id')::bigint END)
        OR (line.id IS NOT NULL AND line.quantity IS NULL) THEN
      RAISE EXCEPTION 'Identité du stock modifiée (%)', pid;
    END IF;
    balance := coalesce(line.quantity, 0);
    expected := coalesce((base->>'quantity')::int, 0);
    head := line."lastMovementId";
    expected_head := (base->>'lastMovementId')::bigint;
    revision := coalesce(line."updatedAt", 0);
    IF (p_op->'absolute') @> to_jsonb(pid) AND (balance <> expected OR head IS DISTINCT FROM expected_head) THEN
      RAISE EXCEPTION 'Inventaire obsolète (%)', pid;
    END IF;
    -- Toute différence antérieure doit elle-même être justifiée jusqu'au solde connu.
    n := balance;
    WHILE head IS DISTINCT FROM expected_head LOOP
      SELECT * INTO previous FROM public.movements WHERE id = head AND "productId" = pid;
      IF NOT FOUND OR previous."stockAfter" IS DISTINCT FROM n OR previous."stockBefore" IS NULL
         OR previous."stockBefore" + previous.quantity IS DISTINCT FROM n
         OR previous."updatedAt" IS NULL OR previous."updatedAt" > revision THEN
        RAISE EXCEPTION 'Historique de stock incomplet (%)', pid;
      END IF;
      n := previous."stockBefore";
      head := previous."previousMovementId";
      revision := previous."updatedAt" - 1;
    END LOOP;
    IF n <> expected THEN RAISE EXCEPTION 'Solde antérieur injustifié (%)', pid; END IF;
    head := line."lastMovementId";
    revision := coalesce(line."updatedAt", 0);
    FOR m IN SELECT c->'row' FROM jsonb_array_elements(changes) c
        WHERE c->>'table' = 'movements' AND (c->'row'->>'productId')::bigint = pid LOOP
      delta := (m->>'quantity')::int;
      IF delta IS NULL OR (m->>'stockBefore')::int IS DISTINCT FROM expected
          OR (m->>'stockAfter')::int IS DISTINCT FROM expected + delta THEN
        RAISE EXCEPTION 'Variation de stock invalide (%)', pid;
      END IF;
      expected := expected + delta;
      IF balance + delta < 0 THEN RAISE EXCEPTION 'Stock insuffisant (%)', pid; END IF;
      revision := greatest(revision + 1, floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint);
      patches := patches || jsonb_build_object(m->>'id', jsonb_build_object(
        'stockBefore', balance, 'stockAfter', balance + delta, 'previousMovementId', head,
        'date', to_char(to_timestamp(revision / 1000.0) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'note', regexp_replace(m->>'note', 'Stock [0-9]+ → [0-9]+$', format('Stock %s → %s', balance, balance + delta)),
        'updatedAt', revision));
      balance := balance + delta;
      head := (m->>'id')::bigint;
    END LOOP;
    IF head IS NULL OR head IS DISTINCT FROM (item->>'lastMovementId')::bigint
       OR expected IS DISTINCT FROM (item->>'quantity')::int THEN
      RAISE EXCEPTION 'Mouvement final manquant (%)', pid;
    END IF;
    patches := patches || jsonb_build_object('s' || pid, jsonb_build_object(
      'quantity', balance, 'lastMovementId', head, 'updatedAt', revision, 'lastUpdated', revision));
  END LOOP;

  FOR change IN SELECT value FROM jsonb_array_elements(changes) LOOP
    relation_name := change->>'table';
    item := change->'row';
    base := change->'base';
    IF relation_name IS NULL OR relation_name NOT IN ('products','sales','saleItems','stock','lots',
        'movements','invoices','purchaseOrders','returns','cashRegister','auditLog','inventories','inventoryAdjustments')
        OR (item->>'id')::bigint IS NULL OR (item->>'updatedAt')::bigint IS NULL
        OR (relation_name IN ('lots','stock','movements','saleItems') AND item->>'productId' IS NULL)
        OR base IS NULL THEN RAISE EXCEPTION 'Ligne de stock invalide'; END IF;

    IF relation_name = 'stock' THEN
      item := item || (patches->('s' || (item->>'productId')));
      IF base <> 'null'::jsonb THEN
        item := jsonb_build_object('id', item->'id', 'productId', item->'productId') ||
                (patches->('s' || (item->>'productId')));
      END IF;
    ELSIF relation_name = 'movements' THEN
      IF base <> 'null'::jsonb THEN RAISE EXCEPTION 'Mouvement déjà enregistré'; END IF;
      item := item || coalesce(patches->(item->>'id'), '{}'::jsonb);
    ELSIF relation_name = 'lots' AND base <> 'null'::jsonb THEN
      SELECT * INTO current_lot FROM public.lots WHERE id = (item->>'id')::bigint FOR UPDATE;
      IF NOT FOUND OR current_lot."productId" IS DISTINCT FROM (item->>'productId')::bigint
        OR current_lot.status IS DISTINCT FROM base->>'status'
        OR coalesce(current_lot.location,'rayon') <> coalesce(base->>'location','rayon')
        OR current_lot."expiryDate" IS DISTINCT FROM base->>'expiryDate'
      THEN RAISE EXCEPTION 'Lot modifié ou indisponible'; END IF;
      n := current_lot.quantity + (item->>'quantity')::int - (base->>'quantity')::int;
      IF n < 0 OR n IS NULL THEN RAISE EXCEPTION 'Lot insuffisant'; END IF;
      IF current_lot.quantity <> (base->>'quantity')::int AND (
          item->>'status' IS DISTINCT FROM base->>'status' OR
          item->>'location' IS DISTINCT FROM base->>'location' OR
          item->>'expiryDate' IS DISTINCT FROM base->>'expiryDate') THEN
        RAISE EXCEPTION 'Modification de lot concurrente';
      END IF;
      revision := greatest(coalesce(current_lot."updatedAt",0) + 1, (item->>'updatedAt')::bigint);
      item := item || jsonb_build_object('quantity', n, 'updatedAt', revision);
    ELSIF base <> 'null'::jsonb THEN
      EXECUTE format('SELECT to_jsonb(t) FROM public.%I t WHERE id = $1 FOR UPDATE', relation_name)
        INTO old_row USING (item->>'id')::bigint;
      IF old_row IS NULL OR (old_row->>'updatedAt')::bigint IS DISTINCT FROM (base->>'version')::bigint THEN
        RAISE EXCEPTION 'Document absent ou modifié (%)', relation_name;
      END IF;
    END IF;

    -- Identifiants SQL issus exclusivement de la liste ci-dessus et du catalogue.
    -- Les colonnes absentes de la requête conservent leurs valeurs par défaut.
    SELECT string_agg(quote_ident(attname), ',' ORDER BY attnum) INTO fields
      FROM pg_attribute WHERE attrelid = format('public.%I', relation_name)::regclass
      AND attnum > 0 AND NOT attisdropped AND attgenerated = '' AND item ? attname::text;
    IF base = 'null'::jsonb THEN
      EXECUTE format('INSERT INTO public.%1$I (%2$s) SELECT %2$s FROM jsonb_populate_record(NULL::public.%1$I, $1)',
          relation_name, fields) USING item;
    ELSE
      EXECUTE format('UPDATE public.%1$I SET (%2$s) = (SELECT %2$s FROM jsonb_populate_record(NULL::public.%1$I, $1)) WHERE id = $2',
          relation_name, fields) USING item, (item->>'id')::bigint;
    END IF;
    GET DIAGNOSTICS affected = ROW_COUNT;
    IF affected <> 1 THEN RAISE EXCEPTION 'Écriture non confirmée (%)', relation_name; END IF;
    -- Ne pas dupliquer les données des patients dans les reçus.
    IF relation_name NOT IN ('stock','movements','lots') THEN
      item := jsonb_strip_nulls(jsonb_build_object('id',item->'id','productId',item->'productId','updatedAt',item->'updatedAt'));
    END IF;
    receipt := receipt || jsonb_build_array(item);
  END LOOP;

  FOREACH pid IN ARRAY product_ids LOOP
    IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = pid) THEN RAISE EXCEPTION 'Produit absent (%)', pid; END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(changes) c WHERE c->>'table' IN ('lots','stock')
               AND (c->'row'->>'productId')::bigint = pid) THEN
      SELECT count(*), coalesce(sum(quantity) FILTER (WHERE status IN ('active','blocked','recalled')),0)
        INTO lot_count,total FROM public.lots WHERE "productId" = pid;
      SELECT quantity INTO balance FROM public.stock WHERE "productId" = pid;
      IF lot_count > 0 AND total IS DISTINCT FROM balance THEN RAISE EXCEPTION 'Écart stock et lots (%)', pid; END IF;
    END IF;
  END LOOP;
  receipt := jsonb_build_object('id',op_id,'rows',receipt);
  INSERT INTO ordivex_private.stock_operations(id,digest,receipt) VALUES (op_id,fingerprint,receipt);
  PERFORM set_config('ordivex.stock_apply', 'off', true);
  RETURN receipt;
END;
$stock$;

REVOKE ALL ON FUNCTION public.ordivex_stock_apply(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ordivex_stock_apply(jsonb) TO authenticated;

NOTIFY pgrst, 'reload schema';

-- Vérification attendue sur une pharmacie neuve :
--   postes_enregistres      = 0     (registre créé mais vide)
--   controle_actif          = false (aucune politique restrictive)
--   fonction_stock_presente = true  (INDISPENSABLE — sans elle, la première
--                                    réception bloque toute la synchro)
--   connexion_employes      = false (le client ne l'appelle que si elle existe)
SELECT (SELECT count(*) FROM ordivex_private.terminals WHERE enabled) AS postes_enregistres,
  (public.ordivex_terminal_status()->>'enforced')::boolean AS controle_actif,
  to_regprocedure('public.ordivex_stock_apply(jsonb)') IS NOT NULL AS fonction_stock_presente,
  to_regprocedure('public.ordivex_employee_login(text,text,text)') IS NOT NULL AS connexion_employes;

-- ═══════════════════════════════════════════════════════════════════════════
-- DIAGNOSTIC FINAL DES PRÉREQUIS 9.13.17
-- Même requête que diagnostic_prerequis_9_13_17.sql, exécutable seul sur une
-- pharmacie déjà en service pour savoir ce qu'il lui reste à migrer.
-- Ici, elle confirme que l'installation est complète : les 5 contrôles doivent
-- tous valoir OK. Lecture seule, aucune donnée consultée — uniquement le
-- catalogue du schéma et les droits.
-- ═══════════════════════════════════════════════════════════════════════════
WITH attendu(nom) AS (
  VALUES ('products'),('stock'),('lots'),('movements'),('suppliers'),('purchaseOrders'),
         ('sales'),('saleItems'),('patients'),('prescriptions'),('alerts'),('cashRegister'),
         ('auditLog'),('settings'),('app_users'),('returns'),('invoices'),('shifts'),
         ('prep_transfers'),('insurances'),('insurancePayments'),('stockValueSnapshots'),
         ('inventories'),('inventoryAdjustments')
),
tables_absentes AS (
  SELECT string_agg(nom, ', ' ORDER BY nom) AS liste
  FROM attendu WHERE to_regclass(format('public.%I', nom)) IS NULL
),
sans_droits AS (
  SELECT string_agg(nom, ', ' ORDER BY nom) AS liste
  FROM attendu
  WHERE to_regclass(format('public.%I', nom)) IS NOT NULL
    AND NOT has_table_privilege('authenticated', format('public.%I', nom), 'SELECT')
),
colonne AS (
  SELECT column_name FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'cashRegister'
)
SELECT * FROM (
  SELECT 1 AS ordre, 'Fonction de stock (ordivex_stock_apply)' AS controle,
    CASE WHEN to_regprocedure('public.ordivex_stock_apply(jsonb)') IS NOT NULL
      THEN 'OK' ELSE 'MANQUANT' END AS etat,
    CASE WHEN to_regprocedure('public.ordivex_stock_apply(jsonb)') IS NOT NULL
      THEN 'Le stock se synchronise.'
      ELSE 'BLOQUANT POUR LE STOCK : executer migration_stock_9_13_8.sql. '
        || 'Le reste (ventes, patients, reglages) se synchronise malgre tout depuis 9.13.17.'
    END AS action
  UNION ALL
  SELECT 2, 'Categorie des mouvements de caisse (cashRegister.category)',
    CASE WHEN EXISTS (SELECT 1 FROM colonne WHERE column_name = 'category')
      THEN 'OK' ELSE 'MANQUANT' END,
    CASE WHEN EXISTS (SELECT 1 FROM colonne WHERE column_name = 'category')
      THEN 'Les journaux de caisse concordent entre postes apres mise a jour.'
      ELSE 'A MIGRER : executer migration_caisse_colonnes_9_13_17.sql. '
        || 'Sans elle, les salaires et avances RH saisis sur un poste apparaissent '
        || 'dans le journal de caisse des AUTRES postes.'
    END
  UNION ALL
  SELECT 3, 'Detail des mouvements de caisse (4 colonnes)',
    CASE WHEN (SELECT count(*) FROM colonne
               WHERE column_name IN ('subCategory','description','employeeId','createdAt')) = 4
      THEN 'OK' ELSE 'PARTIEL' END,
    CASE WHEN (SELECT count(*) FROM colonne
               WHERE column_name IN ('subCategory','description','employeeId','createdAt')) = 4
      THEN 'Detail complet transmis entre postes.'
      ELSE 'FACULTATIF : ces champs ne sont lus que par le module RH, qui reste local. '
        || 'Aucune perte fonctionnelle. migration_caisse_colonnes_9_13_17.sql les ajoute.'
    END
  UNION ALL
  SELECT 4, 'Tables synchronisees (24 attendues)',
    CASE WHEN (SELECT liste FROM tables_absentes) IS NULL THEN 'OK' ELSE 'MANQUANT' END,
    CASE WHEN (SELECT liste FROM tables_absentes) IS NULL
      THEN 'Toutes les tables attendues sont presentes.'
      ELSE 'BLOQUANT POUR CES TABLES : ' || (SELECT liste FROM tables_absentes)
        || '. Comparer avec supabase_installation_complete_nouvelle_pharmacie.sql.'
    END
  UNION ALL
  SELECT 5, 'Droits de lecture du role authenticated',
    CASE WHEN (SELECT liste FROM sans_droits) IS NULL THEN 'OK' ELSE 'MANQUANT' END,
    CASE WHEN (SELECT liste FROM sans_droits) IS NULL
      THEN 'L''application peut lire toutes les tables.'
      ELSE 'BLOQUANT : aucun droit sur ' || (SELECT liste FROM sans_droits)
        || '. Accorder SELECT, INSERT, UPDATE, DELETE au role authenticated.'
    END
) AS resultat
ORDER BY ordre;
COMMIT;
