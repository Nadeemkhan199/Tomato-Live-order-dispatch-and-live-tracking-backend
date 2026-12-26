"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.db = void 0;
exports.resetDatabase = resetDatabase;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const config_1 = require("../config");
const logger_1 = require("../core/logger");
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  role          TEXT NOT NULL,
  name          TEXT,
  email         TEXT UNIQUE,
  password_hash TEXT,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS restaurants (
  id         TEXT PRIMARY KEY,
  name       TEXT,
  lat        REAL NOT NULL,
  lng        REAL NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS riders (
  id           TEXT PRIMARY KEY,
  status       TEXT NOT NULL DEFAULT 'OFFLINE',
  capacity     INTEGER NOT NULL DEFAULT 2,
  last_lat     REAL,
  last_lng     REAL,
  last_ping_at INTEGER,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  id                  TEXT PRIMARY KEY,
  customer_id         TEXT NOT NULL,
  restaurant_id       TEXT NOT NULL,
  status              TEXT NOT NULL,
  payment_status      TEXT NOT NULL DEFAULT 'pending',
  items               TEXT NOT NULL,
  subtotal_cents      INTEGER NOT NULL DEFAULT 0,
  delivery_fee_cents  INTEGER NOT NULL DEFAULT 0,
  total_cents         INTEGER NOT NULL,
  currency            TEXT NOT NULL DEFAULT 'INR',
  delivery_lat        REAL NOT NULL,
  delivery_lng        REAL NOT NULL,
  rider_id            TEXT,
  placed_at           INTEGER NOT NULL,
  accepted_at         INTEGER,
  ready_at            INTEGER,
  assigned_at         INTEGER,
  picked_up_at        INTEGER,
  delivered_at        INTEGER,
  cancelled_at        INTEGER,
  cancel_reason       TEXT,
  created_at          INTEGER NOT NULL,
  updated_at          INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_orders_rider_active ON orders(rider_id, status);
CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);

CREATE TABLE IF NOT EXISTS offers (
  id           TEXT PRIMARY KEY,
  order_id     TEXT NOT NULL,
  rider_id     TEXT NOT NULL,
  status       TEXT NOT NULL,
  distance_m   REAL,
  round        INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL,
  responded_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_offers_order ON offers(order_id, status);
CREATE INDEX IF NOT EXISTS idx_offers_rider ON offers(rider_id, status);
CREATE INDEX IF NOT EXISTS idx_offers_expiry ON offers(status, expires_at);

CREATE TABLE IF NOT EXISTS order_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id   TEXT NOT NULL,
  type       TEXT NOT NULL,
  payload    TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_order ON order_events(order_id, id);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  key           TEXT PRIMARY KEY,
  endpoint      TEXT NOT NULL,
  request_hash  TEXT NOT NULL,
  status_code   INTEGER NOT NULL,
  response_body TEXT NOT NULL,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS payments (
  id         TEXT PRIMARY KEY,
  order_id   TEXT,
  amount     INTEGER,
  currency   TEXT,
  status     TEXT,
  created_at INTEGER NOT NULL,
  raw        TEXT
);

CREATE TABLE IF NOT EXISTS webhook_events (
  id          TEXT PRIMARY KEY,
  type        TEXT,
  received_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS dispatch_jobs (
  id           TEXT PRIMARY KEY,
  order_id     TEXT NOT NULL,
  status       TEXT NOT NULL,
  attempts     INTEGER NOT NULL DEFAULT 0,
  available_at INTEGER NOT NULL,
  last_error   TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jobs_pending ON dispatch_jobs(status, available_at);
`;
/* eslint-disable @typescript-eslint/no-explicit-any */
function wrapStatement(st) {
    return {
        run: (...params) => {
            const r = st.run(...params);
            return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
        },
        get: (...params) => st.get(...params),
        all: (...params) => st.all(...params),
    };
}
function createConnection() {
    if (config_1.config.dbPath !== ':memory:') {
        const dir = path_1.default.dirname(config_1.config.dbPath);
        if (dir && dir !== '.' && !fs_1.default.existsSync(dir))
            fs_1.default.mkdirSync(dir, { recursive: true });
    }
    let client;
    if (config_1.config.dbDriver === 'node-sqlite') {
        // Built-in driver (Node >= 22.5). No native build required.
        const { DatabaseSync } = require('node:sqlite');
        const inner = new DatabaseSync(config_1.config.dbPath);
        client = {
            exec: (sql) => inner.exec(sql),
            pragma: (statement) => inner.exec(`PRAGMA ${statement};`),
            prepare: (sql) => wrapStatement(inner.prepare(sql)),
            close: () => inner.close(),
        };
    }
    else {
        const Database = require('better-sqlite3');
        const inner = new Database(config_1.config.dbPath);
        client = {
            exec: (sql) => inner.exec(sql),
            pragma: (statement) => inner.pragma(statement),
            prepare: (sql) => wrapStatement(inner.prepare(sql)),
            close: () => inner.close(),
        };
    }
    client.pragma('journal_mode = WAL');
    client.pragma('foreign_keys = ON');
    client.pragma('busy_timeout = 5000');
    client.exec(SCHEMA);
    logger_1.logger.info(`SQLite (${config_1.config.dbDriver}) ready at ${config_1.config.dbPath}`);
    return client;
}
exports.db = createConnection();
/** Drop and recreate every table. Test-only. */
function resetDatabase() {
    exports.db.exec(`
    DELETE FROM dispatch_jobs;
    DELETE FROM webhook_events;
    DELETE FROM payments;
    DELETE FROM idempotency_keys;
    DELETE FROM order_events;
    DELETE FROM offers;
    DELETE FROM orders;
    DELETE FROM riders;
    DELETE FROM restaurants;
    DELETE FROM users;
  `);
}
//# sourceMappingURL=index.js.map