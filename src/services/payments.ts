import crypto from 'crypto';
import { config } from '../config';
import { db } from '../db';
import { AppError } from '../core/errors';
import { now, toEpochSeconds } from '../core/ids';
import { logEvent, setPaymentStatus } from './orders';
import { getOrderRow } from './repos';

export interface SignatureCheck {
  valid: boolean;
  ts?: number;
  reason?: string;
}

/**
 * Verifies the `X-Signature: t=<unix>,v1=<hex>` header with
 * HMAC-SHA256(secret, `${t}.${rawBody}`). Also enforces a timestamp tolerance so
 * stale/replayed signatures are rejected.
 */
export function verifySignature(rawBody: Buffer, header: string | undefined): SignatureCheck {
  if (!header) return { valid: false, reason: 'missing_signature' };

  const parts: Record<string, string> = {};
  for (const piece of header.split(',')) {
    const idx = piece.indexOf('=');
    if (idx > 0) parts[piece.slice(0, idx).trim()] = piece.slice(idx + 1).trim();
  }
  const t = parts.t;
  const v1 = parts.v1;
  if (!t || !v1) return { valid: false, reason: 'malformed_signature' };
  if (!/^[0-9a-f]+$/i.test(v1)) return { valid: false, reason: 'malformed_signature' };

  const expected = crypto
    .createHmac('sha256', config.paymentWebhookSecret)
    .update(`${t}.${rawBody.toString('utf8')}`)
    .digest('hex');

  const expectedBuf = Buffer.from(expected, 'hex');
  const providedBuf = Buffer.from(v1, 'hex');
  if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    return { valid: false, reason: 'signature_mismatch' };
  }

  const ts = Number(t);
  if (!Number.isFinite(ts)) return { valid: false, reason: 'bad_timestamp' };
  const skew = Math.abs(toEpochSeconds(now()) - ts);
  if (skew > config.signatureToleranceSeconds) return { valid: false, reason: 'timestamp_out_of_tolerance' };

  return { valid: true, ts };
}

export interface PaymentEvent {
  id: string;
  type: string;
  data?: { order_id?: string; amount?: number };
}

/**
 * Handle a (already signature-verified) webhook. Idempotent on the event id so
 * replayed events never double-apply.
 */
export function handleWebhook(rawBody: Buffer, signatureHeader: string | undefined) {
  const check = verifySignature(rawBody, signatureHeader);
  if (!check.valid) {
    if (check.reason === 'timestamp_out_of_tolerance' || check.reason === 'bad_timestamp') {
      throw AppError.badRequest(`Webhook rejected: ${check.reason}`);
    }
    throw AppError.unauthorized(`Webhook rejected: ${check.reason}`);
  }

  let event: PaymentEvent;
  try {
    event = JSON.parse(rawBody.toString('utf8')) as PaymentEvent;
  } catch {
    throw AppError.badRequest('Invalid JSON body');
  }
  if (!event || typeof event.id !== 'string' || event.id.length === 0) {
    throw AppError.badRequest('Missing event id');
  }

  const ts = now();
  const existing = db.prepare('SELECT id FROM webhook_events WHERE id = ?').get(event.id) as { id: string } | undefined;
  if (existing) {
    return { received: true, idempotent: true, event_id: event.id };
  }

  // Reserve the event id first, roll back if processing fails, so a crashed
  // handler can still be retried.
  db.prepare('INSERT INTO webhook_events (id, type, received_at) VALUES (?, ?, ?)').run(event.id, event.type ?? null, ts);

  try {
    if (event.type === 'payment.succeeded') {
      const orderId = event.data?.order_id;
      if (!orderId) throw AppError.badRequest('data.order_id is required');
      const order = getOrderRow(orderId);
      if (!order) throw AppError.notFound(`Order ${orderId} not found`);

      const amount = typeof event.data?.amount === 'number' ? event.data.amount : order.total_cents;
      db.prepare(
        `INSERT OR REPLACE INTO payments (id, order_id, amount, currency, status, created_at, raw)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(event.id, orderId, amount, order.currency, 'succeeded', ts, JSON.stringify(event));
      setPaymentStatus(orderId, 'paid');
      logEvent(orderId, 'PAYMENT_SUCCEEDED', { payment_id: event.id, amount });
    }
  } catch (e) {
    db.prepare('DELETE FROM webhook_events WHERE id = ?').run(event.id);
    throw e;
  }

  return { received: true, idempotent: false, event_id: event.id };
}
