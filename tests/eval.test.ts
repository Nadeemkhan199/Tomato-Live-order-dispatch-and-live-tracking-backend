import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { auth, buildApp, resetAll } from './helpers';

describe('eval hook: POST /api/eval/actors contract', () => {
  let app: ReturnType<typeof buildApp>;

  beforeEach(() => {
    resetAll();
    app = buildApp();
  });

  it('provisions actors in the exact documented shape with working tokens', async () => {
    const res = await request(app)
      .post('/api/eval/actors')
      .send({ riders: 2, restaurants: 1, customers: 3, near: { lat: 12.9716, lng: 77.5946 }, rider_capacity: 2 });

    expect(res.status).toBe(200);
    expect(res.body.riders).toHaveLength(2);
    expect(res.body.restaurants).toHaveLength(1);
    expect(res.body.customers).toHaveLength(3);

    for (const rider of res.body.riders) {
      expect(typeof rider.id).toBe('string');
      expect(typeof rider.token).toBe('string');
      expect(rider.capacity).toBe(2);
    }
    expect(typeof res.body.restaurants[0].id).toBe('string');
    expect(typeof res.body.restaurants[0].token).toBe('string');
    expect(typeof res.body.customers[0].id).toBe('string');
    expect(typeof res.body.customers[0].token).toBe('string');

    // Riders are provisioned online + available; their token authenticates.
    const rider = res.body.riders[0];
    const ping = await request(app)
      .post(`/api/riders/${rider.id}/location`)
      .set(auth(rider.token))
      .send({ lat: 12.9716, lng: 77.5946 });
    expect(ping.status).toBe(200);
    expect(ping.body.status).toBe('AVAILABLE');
  });
});
