import crypto from 'crypto';
import type { Express } from 'express';
import request from 'supertest';
import { createApp } from '../src/app';
import { config } from '../src/config';
import { db, resetDatabase } from '../src/db';
import { geo } from '../src/geo/geoStore';

export interface Actor {
  id: string;
  token: string;
  capacity?: number;
}

export function buildApp(): Express {
  return createApp();
}

/** Reset all persistent + in-memory state between tests. */
export function resetAll(): void {
  resetDatabase();
  geo.clear();
}

export function auth(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

export async function provision(
  app: Express,
  near = { lat: 12.9716, lng: 77.5946 },
  counts = { riders: 3, restaurants: 1, customers: 1 },
  capacity = 2,
): Promise<{ riders: Actor[]; restaurants: Actor[]; customers: Actor[] }> {
  const res = await request(app)
    .post('/api/eval/actors')
    .send({ ...counts, near, rider_capacity: capacity });
  if (res.status !== 200) throw new Error(`provision failed: ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

/** Build a valid X-Signature header for a webhook payload. */
export function signWebhook(
  payload: unknown,
  secret = config.paymentWebhookSecret,
  t = Math.floor(Date.now() / 1000),
): { raw: Buffer; header: string } {
  const raw = Buffer.from(JSON.stringify(payload), 'utf8');
  const sig = crypto.createHmac('sha256', secret).update(`${t}.${raw.toString('utf8')}`).digest('hex');
  return { raw, header: `t=${t},v1=${sig}` };
}

export async function createOrder(
  app: Express,
  customer: Actor,
  restaurantId: string,
  key: string,
  delivery = { lat: 12.975, lng: 77.6 },
) {
  return request(app)
    .post('/api/orders')
    .set(auth(customer.token))
    .set('Idempotency-Key', key)
    .send({
      restaurant_id: restaurantId,
      items: [{ name: 'Pizza', qty: 1, price_cents: 50000 }],
      delivery,
    });
}

export async function payOrder(
  app: Express,
  orderId: string,
  amount = 50000,
  eventId = `evt_${Math.random().toString(36).slice(2)}`,
) {
  const payload = { id: eventId, type: 'payment.succeeded', data: { order_id: orderId, amount } };
  const { header } = signWebhook(payload);
  return request(app)
    .post('/api/payments/webhook')
    .set('Content-Type', 'application/json')
    .set('X-Signature', header)
    .send(payload);
}

export async function setStatus(
  app: Express,
  token: string,
  orderId: string,
  status: string,
  extra: Record<string, unknown> = {},
) {
  return request(app).post(`/api/orders/${orderId}/status`).set(auth(token)).send({ status, ...extra });
}

/** Pay + accept + ready, leaving the order dispatchable. */
export async function driveToReady(app: Express, orderId: string, total: number, restaurant: Actor) {
  await payOrder(app, orderId, total);
  await setStatus(app, restaurant.token, orderId, 'ACCEPTED');
  return setStatus(app, restaurant.token, orderId, 'READY');
}

export function offerForOrder(orderId: string) {
  return db.prepare('SELECT * FROM offers WHERE order_id = ? ORDER BY created_at DESC').all(orderId) as Array<{
    id: string;
    order_id: string;
    rider_id: string;
    status: string;
    expires_at: number;
  }>;
}

export function orderRow(orderId: string) {
  return db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as {
    id: string;
    status: string;
    payment_status: string;
    rider_id: string | null;
  };
}
