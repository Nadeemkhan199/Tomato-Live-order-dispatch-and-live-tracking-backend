import fs from 'fs';
import path from 'path';
import { config } from '../config';
import { logger } from '../core/logger';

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

export interface SqlStatement {
  run(...params: unknown[]): { changes: number; lastInsertRowid: number };
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

export interface SqlClient {
  exec(sql: string): void;
  pragma(statement: string): void;
  prepare(sql: string): SqlStatement;
  close(): void;
}

/* eslint-disable @typescript-eslint/no-explicit-any */

function wrapStatement(st: any): SqlStatement {
  return {
    run: (...params: unknown[]) => {
      const r = st.run(...params);
      return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
    },
    get: (...params: unknown[]) => st.get(...params),
    all: (...params: unknown[]) => st.all(...params),
  };
}

function createConnection(): SqlClient {
  if (config.dbPath !== ':memory:') {
    const dir = path.dirname(config.dbPath);
    if (dir && dir !== '.' && !fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }

  let client: SqlClient;
  if (config.dbDriver === 'node-sqlite') {
    // Built-in driver (Node >= 22.5). No native build required.
    const { DatabaseSync } = require('node:sqlite') as { DatabaseSync: new (p: string) => any };
    const inner = new DatabaseSync(config.dbPath);
    client = {
      exec: (sql) => inner.exec(sql),
      pragma: (statement) => inner.exec(`PRAGMA ${statement};`),
      prepare: (sql) => wrapStatement(inner.prepare(sql)),
      close: () => inner.close(),
    };
  } else {
    const Database = require('better-sqlite3') as new (p: string) => any;
    const inner = new Database(config.dbPath);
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
  logger.info(`SQLite (${config.dbDriver}) ready at ${config.dbPath}`);
  return client;
}

export const db: SqlClient = createConnection();

/** Drop and recreate every table. Test-only. */
export function resetDatabase(): void {
  db.exec(`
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

// ---- Row types -------------------------------------------------------------

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'READY'
  | 'PICKED_UP'
  | 'DELIVERED'
  | 'CANCELLED';

export type PaymentStatus = 'pending' | 'paid' | 'failed' | 'refunded';

export interface UserRow {
  id: string;
  role: string;
  name: string | null;
  email: string | null;
  password_hash: string | null;
  created_at: number;
}

export interface RestaurantRow {
  id: string;
  name: string | null;
  lat: number;
  lng: number;
  created_at: number;
}

export interface RiderRow {
  id: string;
  status: string;
  capacity: number;
  last_lat: number | null;
  last_lng: number | null;
  last_ping_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface OrderRow {
  id: string;
  customer_id: string;
  restaurant_id: string;
  status: OrderStatus;
  payment_status: PaymentStatus;
  items: string;
  subtotal_cents: number;
  delivery_fee_cents: number;
  total_cents: number;
  currency: string;
  delivery_lat: number;
  delivery_lng: number;
  rider_id: string | null;
  placed_at: number;
  accepted_at: number | null;
  ready_at: number | null;
  assigned_at: number | null;
  picked_up_at: number | null;
  delivered_at: number | null;
  cancelled_at: number | null;
  cancel_reason: string | null;
  created_at: number;
  updated_at: number;
}

export interface OfferRow {
  id: string;
  order_id: string;
  rider_id: string;
  status: string;
  distance_m: number | null;
  round: number;
  created_at: number;
  expires_at: number;
  responded_at: number | null;
}
