-- 001_initial: Lalia's database.
--
-- Products and stock are fully relational: the shop's inventory software is matched
-- against them and every stock change is a stock_movements row.
-- The other records keep the browser's object in `doc` (JSON) with the columns that are
-- filtered, sorted or reported on pulled out beside it, so rich objects (PO versions,
-- price ladders, chat messages) round-trip unchanged while SQL can still query them.
-- Child tables (order_lines, po_versions, po_lines, vendor_items, negotiation_messages)
-- are rebuilt from the parent's doc on every save.
-- History is never deleted: records are archived, audit_log and stock_movements are
-- append-only (enforced by triggers).

CREATE TABLE state_meta (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  revision   INTEGER NOT NULL DEFAULT 0,
  seeded_at  TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE settings (                 -- seq counters, the app's UI settings, client version
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,             -- JSON
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- ── Catalogue and stock ─────────────────────────────────────
CREATE TABLE products (
  id                  TEXT PRIMARY KEY,
  sku                 TEXT UNIQUE,                 -- item code in the inventory software
  name                TEXT NOT NULL,
  ta                  TEXT NOT NULL DEFAULT '',    -- Tamil name
  category            TEXT NOT NULL DEFAULT '',
  unit                TEXT NOT NULL,
  price               REAL NOT NULL DEFAULT 0 CHECK (price >= 0),
  cost                REAL CHECK (cost IS NULL OR cost >= 0),
  stock               REAL NOT NULL DEFAULT 0,
  low_at              REAL,
  default_qty         REAL,
  step                REAL,
  pack_size           REAL,
  pack_unit           TEXT,
  sack_qty            REAL,
  box_qty             REAL,
  max_discount        REAL,
  min_price           REAL,
  auto_pct            REAL,
  synonyms            TEXT NOT NULL DEFAULT '[]',  -- JSON: local names used by the speech parser
  discount_rules      TEXT NOT NULL DEFAULT '[]',  -- JSON: [{minQty, pct}]
  substitutes         TEXT NOT NULL DEFAULT '[]',  -- JSON: product ids
  extra               TEXT NOT NULL DEFAULT '{}',  -- JSON: any other field the app keeps (incoming stock …)
  source              TEXT NOT NULL DEFAULT 'lalia' CHECK (source IN ('lalia', 'inventory')),
  needs_local_names   INTEGER NOT NULL DEFAULT 0,
  inventory_synced_at TEXT,
  row_version         INTEGER NOT NULL DEFAULT 1,  -- ETag for PATCH
  archived            INTEGER NOT NULL DEFAULT 0,
  created_at          TEXT NOT NULL,
  updated_at          TEXT NOT NULL
);
CREATE INDEX ix_products_name ON products (name COLLATE NOCASE);
CREATE INDEX ix_products_updated ON products (updated_at);

CREATE TABLE stock_movements (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id  TEXT NOT NULL REFERENCES products (id),
  delta       REAL NOT NULL,
  stock_after REAL NOT NULL,
  reason      TEXT NOT NULL CHECK (reason IN ('order', 'grn', 'return', 'adjust', 'inventory_sync')),
  ref         TEXT,
  note        TEXT,
  ts          TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX ix_stock_movements_product ON stock_movements (product_id, id);
CREATE TRIGGER stock_movements_no_update BEFORE UPDATE ON stock_movements
BEGIN SELECT RAISE(ABORT, 'stock_movements is append-only'); END;
CREATE TRIGGER stock_movements_no_delete BEFORE DELETE ON stock_movements
BEGIN SELECT RAISE(ABORT, 'stock_movements is append-only'); END;

-- ── People ──────────────────────────────────────────────────
CREATE TABLE customers (
  id TEXT PRIMARY KEY, doc TEXT NOT NULL,
  name TEXT, kind TEXT, phone TEXT,
  archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE vendors (
  id TEXT PRIMARY KEY, doc TEXT NOT NULL,
  name TEXT, kind TEXT, phone TEXT, credit_days INTEGER,
  archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE vendor_items (
  vendor_id  TEXT NOT NULL REFERENCES vendors (id) ON DELETE CASCADE,
  product_id TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (vendor_id, product_id)
);

-- ── Customer orders ─────────────────────────────────────────
CREATE TABLE orders (
  id TEXT PRIMARY KEY, doc TEXT NOT NULL,
  customer_id TEXT, status TEXT, channel TEXT, subtotal REAL, discount REAL, total REAL,
  payment_method TEXT, ts INTEGER,
  archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX ix_orders_customer ON orders (customer_id, ts);
CREATE INDEX ix_orders_status ON orders (status);

CREATE TABLE order_lines (
  order_id TEXT NOT NULL REFERENCES orders (id) ON DELETE CASCADE, line_no INTEGER NOT NULL,
  product_id TEXT, name TEXT, qty REAL, unit TEXT, price REAL, discount_pct REAL, net REAL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (order_id, line_no)
);
CREATE INDEX ix_order_lines_product ON order_lines (product_id);

CREATE TABLE complaints (
  id TEXT PRIMARY KEY, doc TEXT NOT NULL,
  customer_id TEXT, order_id TEXT, status TEXT, ts INTEGER,
  archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE notify_list (
  id TEXT PRIMARY KEY, doc TEXT NOT NULL,
  kind TEXT, customer_id TEXT, product_id TEXT, ts INTEGER,
  archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE chat_sessions (            -- customer chat (messages + draft order), one per customer
  id TEXT PRIMARY KEY, doc TEXT NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

-- ── Purchasing ──────────────────────────────────────────────
CREATE TABLE purchase_orders (
  id TEXT PRIMARY KEY, doc TEXT NOT NULL,
  vendor_id TEXT, status TEXT, version INTEGER, total REAL, ts INTEGER,
  archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX ix_pos_vendor ON purchase_orders (vendor_id, ts);
CREATE INDEX ix_pos_status ON purchase_orders (status);

CREATE TABLE po_versions (              -- every locked version of a PO
  po_id TEXT NOT NULL REFERENCES purchase_orders (id) ON DELETE CASCADE, version INTEGER NOT NULL,
  total REAL, reason TEXT, ts INTEGER, lines TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (po_id, version)
);

CREATE TABLE po_lines (
  po_id TEXT NOT NULL REFERENCES purchase_orders (id) ON DELETE CASCADE, lid TEXT NOT NULL,
  product_id TEXT, raw TEXT, qty REAL, unit TEXT, rate REAL, level TEXT, removed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (po_id, lid)
);
CREATE INDEX ix_po_lines_product ON po_lines (product_id);

CREATE TABLE vendor_calls (
  id TEXT PRIMARY KEY, doc TEXT NOT NULL,
  vendor_id TEXT, po_id TEXT, ts INTEGER,
  archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE ledger_entries (           -- credit book: customer kadan and vendor payables
  id TEXT PRIMARY KEY, doc TEXT NOT NULL,
  party TEXT NOT NULL CHECK (party IN ('customer', 'vendor')), party_id TEXT NOT NULL,
  type TEXT NOT NULL, amount REAL NOT NULL, ts INTEGER, due INTEGER, ref TEXT, method TEXT,
  proof_text TEXT,                       -- what was said ("Kadan-la ezhudhikonga …")
  archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX ix_ledger_party ON ledger_entries (party, party_id, ts);

CREATE TABLE negotiation_threads (
  id TEXT PRIMARY KEY, doc TEXT NOT NULL,
  kind TEXT, status TEXT, customer_id TEXT, vendor_id TEXT, ts INTEGER,
  archived INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE negotiation_messages (
  thread_id TEXT NOT NULL REFERENCES negotiation_threads (id) ON DELETE CASCADE, seq INTEGER NOT NULL,
  message_id TEXT, sender TEXT, kind TEXT, text TEXT, ts INTEGER,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (thread_id, seq)
);

-- ── Inventory software sync ─────────────────────────────────
CREATE TABLE inventory_sync_runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at  TEXT NOT NULL,
  finished_at TEXT,
  source      TEXT NOT NULL,
  file_name   TEXT,
  status      TEXT NOT NULL CHECK (status IN ('running', 'ok', 'review', 'failed')),
  rows        INTEGER NOT NULL DEFAULT 0,
  matched     INTEGER NOT NULL DEFAULT 0,
  updated     INTEGER NOT NULL DEFAULT 0,
  added       INTEGER NOT NULL DEFAULT 0,
  unmatched   TEXT NOT NULL DEFAULT '[]',  -- JSON: Lalia products not in the inventory (kept, never deleted)
  review      TEXT NOT NULL DEFAULT '[]',  -- JSON: changes held for the shopkeeper
  errors      TEXT NOT NULL DEFAULT '[]',  -- JSON: rows that could not be read
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- ── Audit and API bookkeeping ───────────────────────────────
CREATE TABLE audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  ts         TEXT NOT NULL,
  revision   INTEGER NOT NULL,
  entity     TEXT NOT NULL,
  entity_id  TEXT NOT NULL,
  action     TEXT NOT NULL,              -- create | update | archive | reset | sync | accept | reject
  before     TEXT,                       -- JSON (changed fields only for updates)
  after      TEXT,
  source     TEXT NOT NULL CHECK (source IN ('voice', 'tap', 'sync', 'api')),
  client     TEXT,
  request_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX ix_audit_entity ON audit_log (entity, entity_id, id);
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;

CREATE TABLE idempotency_keys (
  client       TEXT NOT NULL,
  key          TEXT NOT NULL,
  method       TEXT NOT NULL,
  path         TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status       INTEGER NOT NULL,
  body         TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (client, key)
);
