import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../src/db';
import { runDispatchTick, runExpiryTick } from '../src/services/dispatch';
import {
  Actor,
  auth,
  buildApp,
  createOrder,
  driveToReady,
  offerForOrder,
  orderRow,
  provision,
  resetAll,
} from './helpers';

async function readyOrder(app: ReturnType<typeof buildApp>, customer: Actor, restaurant: Actor, key: string) {
  const created = await createOrder(app, customer, restaurant.id, key);
  await driveToReady(app, created.body.id, created.body.total, restaurant);
  return created.body.id as string;
}

describe('dispatch: concurrency safety, offers, expiry, capacity', () => {
  let app: ReturnType<typeof buildApp>;

  beforeEach(() => {
    resetAll();
    app = buildApp();
  });

  it('never assigns two riders to one order', async () => {
    const { customers, restaurants, riders } = await provision(app);
    const orderId = await readyOrder(app, customers[0], restaurants[0], 'race-order');
    runDispatchTick();

    const [offer] = offerForOrder(orderId);
    const winner = riders.find((r) => r.id === offer.rider_id)!;
    const accept = await request(app).post(`/api/riders/${winner.id}/offers/${offer.id}/accept`).set(auth(winner.token));
    expect(accept.status).toBe(200);
    expect(orderRow(orderId).rider_id).toBe(winner.id);

    // A competing rider races with a (technically) open offer for the same order.
    const loser = riders.find((r) => r.id !== winner.id)!;
    db.prepare(
      `INSERT INTO offers (id, order_id, rider_id, status, distance_m, round, created_at, expires_at)
       VALUES (?, ?, ?, 'PENDING', 10, 0, ?, ?)`,
    ).run('off_race', orderId, loser.id, Date.now(), Date.now() + 30_000);

    const race = await request(app).post(`/api/riders/${loser.id}/offers/off_race/accept`).set(auth(loser.token));
    expect(race.status).toBe(409);
    expect(race.body.error.code).toBe('already_assigned');
    // The original assignment is untouched.
    expect(orderRow(orderId).rider_id).toBe(winner.id);
  });

  it('moves an expired offer to the next rider', async () => {
    const { customers, restaurants, riders } = await provision(app, undefined, { riders: 3, restaurants: 1, customers: 1 });
    const orderId = await readyOrder(app, customers[0], restaurants[0], 'expire-order');
    runDispatchTick();

    const [first] = offerForOrder(orderId);
    expect(first).toBeTruthy();

    // Expire the open offer and let the expiry sweep requeue the order.
    db.prepare('UPDATE offers SET expires_at = ? WHERE id = ?').run(Date.now() - 1000, first.id);
    runExpiryTick();
    await new Promise((r) => setTimeout(r, 80));
    runDispatchTick();

    const all = offerForOrder(orderId);
    expect(all.length).toBeGreaterThanOrEqual(2);
    const second = all[0];
    expect(second.rider_id).not.toBe(first.rider_id);
    expect(all.find((o) => o.id === first.id)!.status).toBe('EXPIRED');
    expect(riders.some((r) => r.id === second.rider_id)).toBe(true);
  });

  it('rejects accepting an offer after it has expired', async () => {
    const { customers, restaurants, riders } = await provision(app);
    const orderId = await readyOrder(app, customers[0], restaurants[0], 'late-accept');
    runDispatchTick();

    const [offer] = offerForOrder(orderId);
    db.prepare('UPDATE offers SET expires_at = ? WHERE id = ?').run(Date.now() - 1, offer.id);

    const rider = riders.find((r) => r.id === offer.rider_id)!;
    const res = await request(app).post(`/api/riders/${rider.id}/offers/${offer.id}/accept`).set(auth(rider.token));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('offer_expired');
    expect(orderRow(orderId).rider_id).toBeNull();
  });

  it('respects rider capacity (batching up to capacity, then refusing)', async () => {
    const { customers, restaurants, riders } = await provision(
      app,
      undefined,
      { riders: 1, restaurants: 1, customers: 1 },
      2,
    );
    const onlyRider = riders[0];

    const o1 = await readyOrder(app, customers[0], restaurants[0], 'cap-1');
    const o2 = await readyOrder(app, customers[0], restaurants[0], 'cap-2');
    runDispatchTick();

    // Capacity 2 -> the single rider should be offered both orders.
    expect(offerForOrder(o1).length).toBe(1);
    expect(offerForOrder(o2).length).toBe(1);

    for (const orderId of [o1, o2]) {
      const [offer] = offerForOrder(orderId);
      const res = await request(app).post(`/api/riders/${onlyRider.id}/offers/${offer.id}/accept`).set(auth(onlyRider.token));
      expect(res.status).toBe(200);
    }

    // Now at capacity: a third order should not be offered to this rider.
    const o3 = await readyOrder(app, customers[0], restaurants[0], 'cap-3');
    runDispatchTick();
    expect(offerForOrder(o3).length).toBe(0);

    // Even a forced offer cannot exceed capacity.
    db.prepare(
      `INSERT INTO offers (id, order_id, rider_id, status, distance_m, round, created_at, expires_at)
       VALUES (?, ?, ?, 'PENDING', 5, 0, ?, ?)`,
    ).run('off_cap', o3, onlyRider.id, Date.now(), Date.now() + 30_000);
    const forced = await request(app).post(`/api/riders/${onlyRider.id}/offers/off_cap/accept`).set(auth(onlyRider.token));
    expect(forced.status).toBe(409);
    expect(forced.body.error.code).toBe('capacity_exceeded');
  });

  it('lists offers for a rider in the documented shape', async () => {
    const { customers, restaurants, riders } = await provision(app);
    const orderId = await readyOrder(app, customers[0], restaurants[0], 'list-offers');
    runDispatchTick();
    const [offer] = offerForOrder(orderId);
    const rider = riders.find((r) => r.id === offer.rider_id)!;

    const res = await request(app).get(`/api/riders/${rider.id}/offers`).set(auth(rider.token));
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.offers)).toBe(true);
    expect(res.body.offers[0]).toMatchObject({ offer_id: offer.id, order_id: orderId });
  });
});
