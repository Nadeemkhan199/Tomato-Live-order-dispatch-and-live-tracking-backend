import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { config } from '../src/config';
import { db } from '../src/db';
import {
  buildApp,
  createOrder,
  orderRow,
  provision,
  resetAll,
  setStatus,
  signWebhook,
} from './helpers';

function paymentCount(orderId: string): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM payments WHERE order_id = ?').get(orderId) as { n: number };
  return row.n;
}

describe('payments: webhook signature, idempotent processing, payment gate', () => {
  let app: ReturnType<typeof buildApp>;

  beforeEach(() => {
    resetAll();
    app = buildApp();
  });

  it('accepts a correctly signed payment and unlocks the order', async () => {
    const { customers, restaurants } = await provision(app);
    const created = await createOrder(app, customers[0], restaurants[0].id, 'pay-ok');
    const orderId = created.body.id;

    // The order cannot be accepted before payment.
    const beforePay = await setStatus(app, restaurants[0].token, orderId, 'ACCEPTED');
    expect(beforePay.status).toBe(402);
    expect(beforePay.body.error.code).toBe('payment_required');

    const payload = {
      id: 'evt_ok_1',
      type: 'payment.succeeded',
      data: { order_id: orderId, amount: created.body.total },
    };
    const { header } = signWebhook(payload);
    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', header)
      .send(payload);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ received: true, idempotent: false });
    expect(orderRow(orderId).payment_status).toBe('paid');

    // Now the restaurant may accept.
    const accept = await setStatus(app, restaurants[0].token, orderId, 'ACCEPTED');
    expect(accept.status).toBe(200);
  });

  it('rejects a forged signature and leaves the order unpaid', async () => {
    const { customers, restaurants } = await provision(app);
    const created = await createOrder(app, customers[0], restaurants[0].id, 'pay-forge');
    const orderId = created.body.id;

    const payload = { id: 'evt_forge', type: 'payment.succeeded', data: { order_id: orderId, amount: created.body.total } };
    const { header } = signWebhook(payload, 'not-the-real-secret');
    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', header)
      .send(payload);

    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('unauthorized');
    expect(orderRow(orderId).payment_status).toBe('pending');
    expect(paymentCount(orderId)).toBe(0);
  });

  it('rejects a tampered body even with a valid-looking signature header', async () => {
    const { customers, restaurants } = await provision(app);
    const created = await createOrder(app, customers[0], restaurants[0].id, 'pay-tamper');
    const orderId = created.body.id;

    const signed = { id: 'evt_tamper', type: 'payment.succeeded', data: { order_id: orderId, amount: created.body.total } };
    const { header } = signWebhook(signed);
    // Send a *different* body than the one that was signed.
    const tampered = { ...signed, data: { order_id: orderId, amount: 1 } };
    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', header)
      .send(tampered);

    expect(res.status).toBe(401);
    expect(orderRow(orderId).payment_status).toBe('pending');
  });

  it('rejects a stale/replayed signature by timestamp', async () => {
    const { customers, restaurants } = await provision(app);
    const created = await createOrder(app, customers[0], restaurants[0].id, 'pay-stale');

    const payload = { id: 'evt_stale', type: 'payment.succeeded', data: { order_id: created.body.id, amount: created.body.total } };
    const staleT = Math.floor(Date.now() / 1000) - (config.signatureToleranceSeconds + 1000);
    const { header } = signWebhook(payload, config.paymentWebhookSecret, staleT);
    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', header)
      .send(payload);

    expect(res.status).toBe(400);
    expect(orderRow(created.body.id).payment_status).toBe('pending');
  });

  it('rejects a webhook with a missing signature', async () => {
    const { customers, restaurants } = await provision(app);
    const created = await createOrder(app, customers[0], restaurants[0].id, 'pay-nosig');
    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .send({ id: 'evt_nosig', type: 'payment.succeeded', data: { order_id: created.body.id, amount: 1 } });
    expect(res.status).toBe(401);
  });

  it('processes a replayed event id idempotently', async () => {
    const { customers, restaurants } = await provision(app);
    const created = await createOrder(app, customers[0], restaurants[0].id, 'pay-replay');
    const orderId = created.body.id;
    const payload = { id: 'evt_replay', type: 'payment.succeeded', data: { order_id: orderId, amount: created.body.total } };

    const send = () => {
      const { header } = signWebhook(payload);
      return request(app)
        .post('/api/payments/webhook')
        .set('Content-Type', 'application/json')
        .set('X-Signature', header)
        .send(payload);
    };

    const first = await send();
    expect(first.body.idempotent).toBe(false);
    const second = await send();
    expect(second.status).toBe(200);
    expect(second.body.idempotent).toBe(true);

    expect(paymentCount(orderId)).toBe(1);
    expect(orderRow(orderId).payment_status).toBe('paid');
  });

  it('returns 404 for a webhook referencing an unknown order', async () => {
    const payload = { id: 'evt_unknown', type: 'payment.succeeded', data: { order_id: 'ord_missing', amount: 100 } };
    const { header } = signWebhook(payload);
    const res = await request(app)
      .post('/api/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Signature', header)
      .send(payload);
    expect(res.status).toBe(404);
  });
});
