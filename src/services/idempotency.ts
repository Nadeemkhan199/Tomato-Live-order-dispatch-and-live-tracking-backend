import crypto from 'crypto';
import { db } from '../db';
import { AppError } from '../core/errors';
import { now } from '../core/ids';

export function requestHash(body: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(body ?? {})).digest('hex');
}

interface IdempotencyRow {
  key: string;
  endpoint: string;
  request_hash: string;
  status_code: number;
  response_body: string;
}

/**
 * Returns the stored response for a replayed request, or null on first use.
 * Throws if the same key is reused with a different payload.
 */
export function lookupIdempotency(key: string, endpoint: string, hash: string): { status_code: number; body: unknown } | null {
  const row = db.prepare('SELECT * FROM idempotency_keys WHERE key = ?').get(key) as IdempotencyRow | undefined;
  if (!row) return null;
  if (row.endpoint !== endpoint || row.request_hash !== hash) {
    throw AppError.conflict('idempotency_conflict', 'Idempotency-Key was reused with a different request body');
  }
  return { status_code: row.status_code, body: JSON.parse(row.response_body) as unknown };
}

export function saveIdempotency(key: string, endpoint: string, hash: string, statusCode: number, body: unknown): void {
  db.prepare(
    `INSERT OR REPLACE INTO idempotency_keys (key, endpoint, request_hash, status_code, response_body, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(key, endpoint, hash, statusCode, JSON.stringify(body), now());
}
