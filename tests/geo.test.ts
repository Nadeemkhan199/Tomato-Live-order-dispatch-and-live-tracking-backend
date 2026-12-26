import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { config } from '../src/config';
import { signToken } from '../src/core/auth';
import { db } from '../src/db';
import { GeoStore, haversineMeters, geo } from '../src/geo/geoStore';
import { getRiderRow } from '../src/services/repos';
import { offlineScan } from '../src/services/riders';
import { auth, buildApp, provision, resetAll } from './helpers';

const NEAR = { lat: 12.9716, lng: 77.5946 };

describe('geo: spatial index, nearest queries, offline detection', () => {
  let app: ReturnType<typeof buildApp>;

  beforeEach(() => {
    resetAll();
    app = buildApp();
  });

  describe('GeoStore', () => {
    it('returns nearest points sorted by distance and obeys the radius', () => {
      const store = new GeoStore();
      store.update('a', NEAR.lat, NEAR.lng); // 0 m
      store.update('b', NEAR.lat + 0.01, NEAR.lng); // ~1.1 km
      store.update('c', NEAR.lat + 0.5, NEAR.lng); // ~55 km

      const within = store.nearest(NEAR.lat, NEAR.lng, { radiusM: 5000 });
      expect(within.map((p) => p.id)).toEqual(['a', 'b']);
      expect(within[0].distance_m).toBeLessThan(within[1].distance_m);

      const all = store.nearest(NEAR.lat, NEAR.lng, { radiusM: 100_000 });
      expect(all.map((p) => p.id)).toEqual(['a', 'b', 'c']);
    });

    it('honours the limit and moves points between cells', () => {
      const store = new GeoStore();
      store.update('a', NEAR.lat, NEAR.lng);
      store.update('b', NEAR.lat + 0.01, NEAR.lng);
      expect(store.nearest(NEAR.lat, NEAR.lng, { radiusM: 5000, limit: 1 }).map((p) => p.id)).toEqual(['a']);

      // Move 'a' far away; nearest should now be 'b'.
      store.update('a', NEAR.lat + 10, NEAR.lng);
      expect(store.nearest(NEAR.lat, NEAR.lng, { radiusM: 5000 }).map((p) => p.id)).toEqual(['b']);
    });

    it('removes points and reports stale ones', () => {
      const store = new GeoStore();
      const old = Date.now() - 120_000;
      store.update('fresh', NEAR.lat, NEAR.lng, Date.now());
      store.update('stale', NEAR.lat + 0.001, NEAR.lng, old);
      expect(store.stale(60_000).map((p) => p.id)).toEqual(['stale']);

      store.remove('fresh');
      expect(store.get('fresh')).toBeUndefined();
      expect(store.nearest(NEAR.lat, NEAR.lng, { radiusM: 5000 }).map((p) => p.id)).toEqual(['stale']);
    });

    it('haversine is symmetric and zero for identical points', () => {
      expect(haversineMeters(NEAR.lat, NEAR.lng, NEAR.lat, NEAR.lng)).toBe(0);
      const d1 = haversineMeters(NEAR.lat, NEAR.lng, NEAR.lat + 0.01, NEAR.lng);
      const d2 = haversineMeters(NEAR.lat + 0.01, NEAR.lng, NEAR.lat, NEAR.lng);
      expect(Math.abs(d1 - d2)).toBeLessThan(0.001);
    });
  });

  describe('location ingest + offline detection', () => {
    it('stores a ping and revives an OFFLINE rider to AVAILABLE', async () => {
      const { riders } = await provision(app, NEAR, { riders: 1, restaurants: 0, customers: 0 });
      const rider = riders[0];

      db.prepare('UPDATE riders SET status = ? WHERE id = ?').run('OFFLINE', rider.id);
      geo.remove(rider.id);

      const res = await request(app)
        .post(`/api/riders/${rider.id}/location`)
        .set(auth(rider.token))
        .send({ lat: NEAR.lat, lng: NEAR.lng });

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('AVAILABLE');
      expect(geo.get(rider.id)).toBeTruthy();
    });

    it('marks riders silent past the window as OFFLINE and drops them from the index', async () => {
      const { riders } = await provision(app, NEAR, { riders: 1, restaurants: 0, customers: 0 });
      const rider = riders[0];

      geo.update(rider.id, NEAR.lat, NEAR.lng, Date.now() - (config.riderOfflineSeconds * 1000 + 5000));
      const marked = offlineScan();

      expect(marked).toContain(rider.id);
      expect(geo.get(rider.id)).toBeUndefined();
      expect(getRiderRow(rider.id)!.status).toBe('OFFLINE');
    });

    it('validates coordinates and rejects unknown riders', async () => {
      const { riders } = await provision(app, NEAR, { riders: 1, restaurants: 0, customers: 0 });

      const bad = await request(app)
        .post(`/api/riders/${riders[0].id}/location`)
        .set(auth(riders[0].token))
        .send({ lat: 200, lng: NEAR.lng });
      expect(bad.status).toBe(400);
      expect(bad.body.error.code).toBe('validation_error');

      const ghost = signToken({ id: 'ridr_ghost', role: 'rider' });
      const missing = await request(app)
        .post('/api/riders/ridr_ghost/location')
        .set(auth(ghost))
        .send({ lat: NEAR.lat, lng: NEAR.lng });
      expect(missing.status).toBe(404);
    });

    it('forbids a rider from pinging on behalf of another rider', async () => {
      const { riders } = await provision(app, NEAR, { riders: 2, restaurants: 0, customers: 0 });
      const res = await request(app)
        .post(`/api/riders/${riders[1].id}/location`)
        .set(auth(riders[0].token))
        .send({ lat: NEAR.lat, lng: NEAR.lng });
      expect(res.status).toBe(403);
    });
  });
});
