import type { AddressInfo } from 'net';
import type { Express } from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { hub } from '../src/realtime/hub';
import { computeEta } from '../src/realtime/eta';
import { getOrderRow } from '../src/services/repos';
import { ingestLocation } from '../src/services/riders';
import { runDispatchTick } from '../src/services/dispatch';
import {
  Actor,
  auth,
  buildApp,
  createOrder,
  driveToReady,
  offerForOrder,
  provision,
  resetAll,
  setStatus,
} from './helpers';

async function withServer<T>(app: Express, fn: (baseUrl: string) => Promise<T>): Promise<T> {
  const server = app.listen(0);
  await new Promise<void>((r) => server.once('listening', () => r()));
  const { port } = server.address() as AddressInfo;
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
}

async function readSseFirstFrame(url: string, token: string, timeoutMs = 4000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (!buf.includes('\n\n')) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
    }
    return { status: res.status, contentType: res.headers.get('content-type') ?? '', text: buf };
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function readyAssignedOrder(app: Express) {
  const provisioned = await provision(app, undefined, { riders: 3, restaurants: 1, customers: 1 });
  const created = await createOrder(app, provisioned.customers[0], provisioned.restaurants[0].id, `trk-${Math.random()}`);
  const orderId = created.body.id as string;
  await driveToReady(app, orderId, created.body.total, provisioned.restaurants[0]);
  runDispatchTick();
  const [offer] = offerForOrder(orderId);
  const rider = provisioned.riders.find((r) => r.id === offer.rider_id) as Actor;
  const accept = await request(app).post(`/api/riders/${rider.id}/offers/${offer.id}/accept`).set(auth(rider.token));
  if (accept.status !== 200) throw new Error(`accept failed: ${accept.status}`);
  return { ...provisioned, orderId, rider };
}

describe('realtime: ETA computation and live tracking frames', () => {
  let app: ReturnType<typeof buildApp>;

  beforeEach(() => {
    resetAll();
    app = buildApp();
  });

  it('reports AWAITING_RIDER before a rider is assigned', async () => {
    const { customers, restaurants } = await provision(app, undefined, { riders: 0, restaurants: 1, customers: 1 });
    const created = await createOrder(app, customers[0], restaurants[0].id, 'eta-none');
    const eta = computeEta(getOrderRow(created.body.id)!);
    expect(eta.stage).toBe('AWAITING_RIDER');
    expect(eta.eta_seconds).toBeNull();
    expect(eta.rider).toBeNull();
  });

  it('reports EN_ROUTE_TO_RESTAURANT then EN_ROUTE_TO_CUSTOMER, updating as the rider moves', async () => {
    const { orderId, rider } = await readyAssignedOrder(app);

    const assigned = computeEta(getOrderRow(orderId)!);
    expect(assigned.stage).toBe('EN_ROUTE_TO_RESTAURANT');
    expect(assigned.eta_seconds).toBeGreaterThan(0);
    expect(assigned.distance_m).toBeGreaterThan(0);
    expect(assigned.rider?.id).toBe(rider.id);

    const pickedUp = await setStatus(app, rider.token, orderId, 'PICKED_UP');
    expect(pickedUp.status).toBe(200);

    // Rider far from the customer.
    ingestLocation(rider.id, { lat: 13.05, lng: 77.75 });
    const far = computeEta(getOrderRow(orderId)!);
    expect(far.stage).toBe('EN_ROUTE_TO_CUSTOMER');

    // Rider arrives at the customer -> ETA must drop.
    ingestLocation(rider.id, { lat: 12.975, lng: 77.6 });
    const near = computeEta(getOrderRow(orderId)!);
    expect(near.stage).toBe('EN_ROUTE_TO_CUSTOMER');
    expect(near.eta_seconds).toBeLessThan(far.eta_seconds!);
  });

  it('reports COMPLETED once delivered', async () => {
    const { orderId, rider } = await readyAssignedOrder(app);
    await setStatus(app, rider.token, orderId, 'PICKED_UP');
    await setStatus(app, rider.token, orderId, 'DELIVERED');
    const eta = computeEta(getOrderRow(orderId)!);
    expect(eta.stage).toBe('COMPLETED');
    expect(eta.eta_seconds).toBe(0);
  });

  it('publishes location + eta frames to the order channel on rider pings', async () => {
    const { orderId, rider } = await readyAssignedOrder(app);

    const frames: string[] = [];
    const mockRes = {
      write: (s: string) => {
        frames.push(s);
        return true;
      },
    };
    const unsubscribe = hub.subscribe(orderId, mockRes as never);
    ingestLocation(rider.id, { lat: 12.98, lng: 77.61 });
    unsubscribe();

    const joined = frames.join('');
    expect(joined).toContain('event: location');
    expect(joined).toContain('event: eta');
    expect(joined).toContain(orderId);
  });

  it('streams an SSE snapshot frame from GET /api/orders/:id/track', async () => {
    const { customers, restaurants } = await provision(app, undefined, { riders: 0, restaurants: 1, customers: 1 });
    const created = await createOrder(app, customers[0], restaurants[0].id, 'sse-snap');

    await withServer(app, async (base) => {
      const { status, contentType, text } = await readSseFirstFrame(
        `${base}/api/orders/${created.body.id}/track`,
        customers[0].token,
      );
      expect(status).toBe(200);
      expect(contentType).toContain('text/event-stream');
      expect(text).toContain('event: snapshot');
      expect(text).toContain(created.body.id);
      expect(text).toContain('"stage":"AWAITING_RIDER"');
    });
  });
});
