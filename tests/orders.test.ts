import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db';
import { runDispatchTick } from '../src/services/dispatch';
import {
  auth,
  buildApp,
  createOrder,
  driveToReady,
  offerForOrder,
  orderRow,
  provision,
  resetAll,
  setStatus,
} from './helpers';

describe('orders: auth, state machine, idempotency', () => {
  let app: ReturnType<typeof buildApp>;

  beforeEach(() => {
    resetAll();
    app = buildApp();
  });

  it('requires authentication and a valid role', async () => {
    const res = await request(app).post('/api/orders').set('Idempotency-Key', 'k').send({});
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('unauthorized');
  });

  it('validates the request body with a consistent error shape', async () => {
    const { customers, restaurants } = await provision(app);
    const res = await request(app)
      .post('/api/orders')
      .set(auth(customers[0].token))
      .set('Idempotency-Key', 'k-bad')
      .send({ restaurant_id: restaurants[0].id, items: [], delivery: { lat: 1, lng: 1 } });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_error');
    expect(Array.isArray(res.body.error.details)).toBe(true);
  });

  it('requires the Idempotency-Key header', async () => {
    const { customers, restaurants } = await provision(app);
    const res = await request(app)
      .post('/api/orders')
      .set(auth(customers[0].token))
      .send({ restaurant_id: restaurants[0].id, items: [{ name: 'x', qty: 1, price_cents: 1 }], delivery: { lat: 1, lng: 1 } });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/Idempotency-Key/);
  });

  it('creates an order idempotently (no duplicates on replay)', async () => {
    const { customers, restaurants } = await provision(app);
    const first = await createOrder(app, customers[0], restaurants[0].id, 'same-key');
    expect(first.status).toBe(201);
    expect(first.body.status).toBe('PLACED');
    expect(typeof first.body.total).toBe('number');

    const replay = await createOrder(app, customers[0], restaurants[0].id, 'same-key');
    expect(replay.status).toBe(201);
    expect(replay.body.id).toBe(first.body.id);
    expect(replay.headers['idempotency-replayed']).toBe('true');

    const count = db.prepare('SELECT COUNT(*) AS n FROM orders').get() as { n: number };
    expect(count.n).toBe(1);
  });

  it('rejects reusing an idempotency key with a different body', async () => {
    const { customers, restaurants } = await provision(app);
    await createOrder(app, customers[0], restaurants[0].id, 'reuse-key');
    const different = await request(app)
      .post('/api/orders')
      .set(auth(customers[0].token))
      .set('Idempotency-Key', 'reuse-key')
      .send({
        restaurant_id: restaurants[0].id,
        items: [{ name: 'Burger', qty: 2, price_cents: 100 }],
        delivery: { lat: 2, lng: 2 },
      });
    expect(different.status).toBe(409);
    expect(different.body.error.code).toBe('idempotency_conflict');
  });

  it('enforces legal transitions and the payment gate', async () => {
    const { customers, restaurants } = await provision(app);
    const created = await createOrder(app, customers[0], restaurants[0].id, 'flow-key');
    const orderId = created.body.id;

    const illegal = await setStatus(app, restaurants[0].token, orderId, 'READY');
    expect(illegal.status).toBe(409);
    expect(illegal.body.error.code).toBe('invalid_transition');

    const unpaidAccept = await setStatus(app, restaurants[0].token, orderId, 'ACCEPTED');
    expect(unpaidAccept.status).toBe(402);
    expect(unpaidAccept.body.error.code).toBe('payment_required');

    const ready = await driveToReady(app, orderId, created.body.total, restaurants[0]);
    expect(ready.status).toBe(200);
    expect(ready.body.status).toBe('READY');
  });

  it('drives a full happy path through dispatch to delivery', async () => {
    const { customers, restaurants, riders } = await provision(app, undefined, { riders: 3, restaurants: 1, customers: 1 });
    const created = await createOrder(app, customers[0], restaurants[0].id, 'full-key');
    const orderId = created.body.id;
    await driveToReady(app, orderId, created.body.total, restaurants[0]);

    expect(runDispatchTick()).toBeGreaterThanOrEqual(1);

    const offers = offerForOrder(orderId);
    expect(offers.length).toBe(1);
    const assignRider = riders.find((r) => r.id === offers[0].rider_id)!;

    const accept = await request(app)
      .post(`/api/riders/${assignRider.id}/offers/${offers[0].id}/accept`)
      .set(auth(assignRider.token));
    expect(accept.status).toBe(200);
    expect(orderRow(orderId).rider_id).toBe(assignRider.id);

    const pickup = await setStatus(app, assignRider.token, orderId, 'PICKED_UP');
    expect(pickup.status).toBe(200);
    const delivered = await setStatus(app, assignRider.token, orderId, 'DELIVERED');
    expect(delivered.status).toBe(200);
    expect(orderRow(orderId).status).toBe('DELIVERED');
  });

  it('blocks a rider who is not a party from advancing an order', async () => {
    const { customers, restaurants, riders } = await provision(app);
    const created = await createOrder(app, customers[0], restaurants[0].id, 'unauth-key');
    await driveToReady(app, created.body.id, created.body.total, restaurants[0]);
    const res = await setStatus(app, riders[0].token, created.body.id, 'PICKED_UP');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('forbidden');
  });

  it('blocks pickup of a READY order that has no assigned rider (admin path)', async () => {
    const { customers, restaurants } = await provision(app);
    const admin = await request(app)
      .post('/api/auth/register')
      .send({ role: 'admin', name: 'ops', email: 'ops@tomato.test', password: 'secret123' });
    expect(admin.status).toBe(201);
    const adminToken = admin.body.token as string;

    const created = await createOrder(app, customers[0], restaurants[0].id, 'unauth-admin');
    await driveToReady(app, created.body.id, created.body.total, restaurants[0]);
    const res = await setStatus(app, adminToken, created.body.id, 'PICKED_UP');
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('no_rider_assigned');
  });

  it('forbids unrelated customers from reading an order', async () => {
    const { customers, restaurants } = await provision(app, undefined, { riders: 0, restaurants: 1, customers: 2 });
    const created = await createOrder(app, customers[0], restaurants[0].id, 'view-key');
    const res = await request(app).get(`/api/orders/${created.body.id}`).set(auth(customers[1].token));
    expect(res.status).toBe(403);
  });
});
