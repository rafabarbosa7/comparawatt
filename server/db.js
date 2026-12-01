// Base de dados SQLite (módulo nativo node:sqlite — sem dependências nativas a compilar).
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS sources (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,            -- official-dataset | supplier-api | supplier-web
  url TEXT,
  description TEXT,
  enabled INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT NOT NULL,
  trigger TEXT NOT NULL,          -- schedule | startup | manual | cli
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL,           -- running | published | unchanged | rejected | failed
  message TEXT,
  snapshot_id INTEGER
);

CREATE TABLE IF NOT EXISTS snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT NOT NULL,
  source_url TEXT NOT NULL,
  source_published_at TEXT,       -- data/hora de publicação indicada pela fonte
  fetched_at TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  status TEXT NOT NULL,           -- published | rejected
  offers_count INTEGER,
  prices_count INTEGER,
  report TEXT                     -- JSON com o relatório de validação
);
CREATE INDEX IF NOT EXISTS idx_snapshots_status ON snapshots(status, id);

CREATE TABLE IF NOT EXISTS suppliers (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  website TEXT,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS offers (
  code TEXT PRIMARY KEY,
  supplier_code TEXT NOT NULL,
  name TEXT NOT NULL,
  segment TEXT,
  supply TEXT,
  meterings TEXT,
  duration_months INTEGER,
  valid_from TEXT,
  valid_to TEXT,
  indexed INTEGER, renewable INTEGER, restricted INTEGER, loyalty INTEGER,
  social_tariff INTEGER, extra_services INTEGER,
  services_cost_vat REAL, services_cost_novat REAL,
  dd_required INTEGER, dd_accepted INTEGER,
  efatura_required INTEGER, paper_available INTEGER,
  contract_online INTEGER, contract_store INTEGER, contract_phone INTEGER,
  refund_fixed REAL, refund_tf_pct REAL, refund_tw_pct REAL, refund_w REAL,
  newclient_fixed REAL, newclient_tf_pct REAL, newclient_tw_pct REAL, newclient_w REAL, newclient_note TEXT,
  gas_refund_tf_pct REAL, gas_refund_tw_pct REAL, gas_refund_w REAL,
  gas_newclient_tf_pct REAL, gas_newclient_tw_pct REAL, gas_newclient_w REAL,
  text_offer TEXT, text_erse TEXT, text_price_update TEXT, text_restrictions TEXT,
  text_loyalty TEXT, text_refunds TEXT, text_billing TEXT,
  link_supplier TEXT, link_offer TEXT, link_sheet TEXT, link_conditions TEXT, link_contract TEXT, phone TEXT,
  hash TEXT NOT NULL,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  last_confirmed TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  source_id TEXT NOT NULL,
  snapshot_id INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_offers_supplier ON offers(supplier_code);

CREATE TABLE IF NOT EXISTS prices (
  offer_code TEXT NOT NULL,
  power REAL NOT NULL,
  metering INTEGER NOT NULL,      -- 1 simples | 2 bi-horária | 3 tri-horária
  tf REAL NOT NULL,               -- termo de potência €/dia sem IVA
  e1 REAL, e2 REAL, e3 REAL,      -- €/kWh sem IVA (ver docs para ordem por opção)
  first_seen TEXT NOT NULL,
  last_confirmed TEXT NOT NULL,
  snapshot_id INTEGER NOT NULL,
  PRIMARY KEY (offer_code, power, metering)
);
CREATE INDEX IF NOT EXISTS idx_prices_lookup ON prices(power, metering);

CREATE TABLE IF NOT EXISTS price_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  offer_code TEXT NOT NULL,
  power REAL NOT NULL,
  metering INTEGER NOT NULL,
  tf REAL, e1 REAL, e2 REAL, e3 REAL,
  effective_date TEXT,            -- "Data ini" declarada pelo comercializador
  detected_from TEXT NOT NULL,    -- quando o sistema detetou este preço
  detected_to TEXT,               -- quando deixou de estar em vigor (NULL = atual)
  snapshot_id INTEGER NOT NULL,
  source_published_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_hist ON price_history(offer_code, power, metering, detected_from);

CREATE TABLE IF NOT EXISTS gas_prices (
  offer_code TEXT NOT NULL,
  escalao INTEGER NOT NULL,       -- 1..4 (consumo anual: ≤220, 221–500, 501–1000, 1001–10000 m3)
  ord TEXT NOT NULL DEFAULT '',   -- operador da rede de distribuição (só nas tarifas reguladas)
  tf REAL NOT NULL,               -- termo fixo €/dia sem IVA
  tv REAL NOT NULL,               -- energia €/kWh sem IVA
  first_seen TEXT NOT NULL,
  last_confirmed TEXT NOT NULL,
  snapshot_id INTEGER NOT NULL,
  PRIMARY KEY (offer_code, escalao, ord)
);
CREATE TABLE IF NOT EXISTS gas_price_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  offer_code TEXT NOT NULL, escalao INTEGER NOT NULL, ord TEXT NOT NULL DEFAULT '',
  tf REAL, tv REAL,
  effective_date TEXT, detected_from TEXT NOT NULL, detected_to TEXT,
  snapshot_id INTEGER NOT NULL, source_published_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_gas_hist ON gas_price_history(offer_code, escalao, ord, detected_from);

CREATE TABLE IF NOT EXISTS changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  detected_at TEXT NOT NULL,
  snapshot_id INTEGER NOT NULL,
  source_published_at TEXT,
  type TEXT NOT NULL,             -- new_offer | offer_removed | price_change | conditions_change | new_supplier
  energy TEXT NOT NULL DEFAULT 'ele', -- ele | gas
  escalao INTEGER,
  supplier_code TEXT,
  offer_code TEXT,
  power REAL,
  metering INTEGER,
  field TEXT,
  old_value TEXT,
  new_value TEXT,
  effective_date TEXT
);
CREATE INDEX IF NOT EXISTS idx_changes_time ON changes(detected_at DESC);
CREATE INDEX IF NOT EXISTS idx_changes_offer ON changes(offer_code);

CREATE TABLE IF NOT EXISTS market_stats (
  snapshot_id INTEGER PRIMARY KEY,
  source_published_at TEXT,
  computed_at TEXT NOT NULL,
  data TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  last_notified_at TEXT,
  level TEXT NOT NULL,            -- info | warning | critical
  code TEXT NOT NULL,
  message TEXT NOT NULL,
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_alerts_open ON alerts(code, resolved_at);
`;

let db;

export function openDb(file = config.dbPath) {
  if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
  const d = new DatabaseSync(file);
  d.exec(SCHEMA);
  migrate(d);
  return d;
}

/** Migrações aditivas para bases de dados criadas por versões anteriores. */
function migrate(d) {
  const cols = (t) => d.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  const add = (t, c, def) => { if (!cols(t).includes(c)) d.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`); };
  add("changes", "energy", "TEXT NOT NULL DEFAULT 'ele'");
  add("changes", "escalao", "INTEGER");
  for (const c of ["gas_refund_tf_pct", "gas_refund_tw_pct", "gas_refund_w", "gas_newclient_tf_pct", "gas_newclient_tw_pct", "gas_newclient_w"]) add("offers", c, "REAL");
  add("offers", "newclient_note", "TEXT");
}

export function getDb() {
  if (!db) db = openDb();
  return db;
}

export function setDb(d) {
  db = d;
}

/** Executa fn dentro de uma transação (rollback em caso de erro). */
export function tx(d, fn) {
  d.exec("BEGIN IMMEDIATE");
  try {
    const r = fn();
    d.exec("COMMIT");
    return r;
  } catch (e) {
    d.exec("ROLLBACK");
    throw e;
  }
}

export const nowIso = () => new Date().toISOString();
