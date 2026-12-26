/**
 * G2 simulator: spins up N moving riders and places M orders, driving each order
 * through payment -> ACCEPTED -> READY so the dispatch worker has to assign them.
 *
 * Usage:
 *   # start the server first (npm run dev) with ENABLE_EVAL=true
 *   npm run simulate
 *
 * Env: BASE_URL, RIDERS=100, ORDERS=200, RESTAURANTS=8, RIDER_CAPACITY=2,
 *      DURATION_MS=120000, PING_MS=1000, TRAVEL_MS=4000, CONCURRENCY=25,
 *      NEAR_LAT=12.9716, NEAR_LNG=77.5946
 */
import { api, BASE, jitter, signWebhook, sleep, stepToward } from './client';

const cfg = {
  riders: num('RIDERS', 100),
  orders: num('ORDERS', 200),
  restaurants: num('RESTAURANTS', 8),
  capacity: num('RIDER_CAPACITY', 2),
  durationMs: num('DURATION_MS', 120_000),
  pingMs: num('PING_MS', 1_000),
  travelMs: num('TRAVEL_MS', 4_000),
  concurrency: num('CONCURRENCY', 25),
  near: { lat: num('NEAR_LAT', 12.9716), lng: num('NEAR_LNG', 77.5946) },
};

function num(name: string, def: number): number {
  const v = process.env[name];
  if (v === undefined || v === '') return def;
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}

interface Actor {
  id: string;
  token: string;
  capacity?: number;
}

interface Rider {
  actor: Actor;
  pos: { lat: number; lng: number };
  wander: { lat: number; lng: number };
  accepted: number;
  completed: number;
}

const assignments = new Map<string, string>(); // orderId -> riderId (first winner)
const report = {
  created: 0,
  readied: 0,
  accepted: 0,
  completed: 0,
  doubleAssignments: 0,
  errors: 0,
};

async function main(): Promise<void> {
  console.log(`[sim] target ${BASE}`);
  const health = await api('/health').catch(() => null);
  if (!health || health.status !== 200) {
    console.error('[sim] server not reachable. Start it with `npm run dev` first.');
    process.exit(1);
  }
  if (!health.body.eval_enabled) {
    console.error('[sim] ENABLE_EVAL is not enabled on the server.');
    process.exit(1);
  }

  const actors = await api('/api/eval/actors', {
    method: 'POST',
    body: {
      riders: cfg.riders,
      restaurants: cfg.restaurants,
      customers: cfg.orders,
      near: cfg.near,
      rider_capacity: cfg.capacity,
    },
  });
  if (actors.status !== 200) {
    console.error(`[sim] failed to provision actors: ${actors.status} ${JSON.stringify(actors.body)}`);
    process.exit(1);
  }
  const riders: Rider[] = actors.body.riders.map((r: Actor) => ({
    actor: r,
    pos: { lat: cfg.near.lat + jitter(), lng: cfg.near.lng + jitter() },
    wander: { lat: cfg.near.lat + jitter(), lng: cfg.near.lng + jitter() },
    accepted: 0,
    completed: 0,
  }));
  console.log(`[sim] provisioned ${riders.length} riders, ${actors.body.restaurants.length} restaurants, ${actors.body.customers.length} customers`);

  const state = { running: true, deadline: Date.now() + cfg.durationMs };
  const riderTasks = riders.map((r) => riderLoop(r, state));

  console.log(`[sim] placing ${cfg.orders} orders...`);
  const placed: Array<{ id: string; token: string }> = [];
  await pool(range(cfg.orders), cfg.concurrency, async (i) => {
    const customer = actors.body.customers[i % actors.body.customers.length];
    const restaurant = actors.body.restaurants[i % actors.body.restaurants.length];
    const order = await placeOrder(customer, restaurant, i);
    if (order) placed.push(order);
  });
  console.log(`[sim] created ${report.created} orders, ${report.readied} READY`);

  // Wait for dispatch to drain, then stop the riders.
  const drained = await waitForDrain(placed, state);
  state.running = false;
  await Promise.allSettled(riderTasks);

  printReport(drained, placed.length);
}

/** Create one order, pay it, and drive it to READY so dispatch can pick it up. */
async function placeOrder(customer: Actor, restaurant: Actor, i: number): Promise<{ id: string; token: string } | null> {
  try {
    const created = await api('/api/orders', {
      method: 'POST',
      token: customer.token,
      headers: { 'Idempotency-Key': `sim-${i}-${Date.now()}` },
      body: {
        restaurant_id: restaurant.id,
        items: [{ name: 'Pizza', qty: 1, price_cents: 40000 + (i % 5) * 1000 }],
        delivery: { lat: cfg.near.lat + jitter(), lng: cfg.near.lng + jitter() },
      },
    });
    if (created.status !== 201) {
      report.errors++;
      return null;
    }
    report.created++;
    const orderId = created.body.id as string;

    const payload = { id: `evt_sim_${i}_${Date.now()}`, type: 'payment.succeeded', data: { order_id: orderId, amount: created.body.total } };
    await api('/api/payments/webhook', { method: 'POST', headers: { 'X-Signature': signWebhook(payload) }, body: payload });

    await api(`/api/orders/${orderId}/status`, { method: 'POST', token: restaurant.token, body: { status: 'ACCEPTED' } });
    const ready = await api(`/api/orders/${orderId}/status`, { method: 'POST', token: restaurant.token, body: { status: 'READY' } });
    if (ready.status === 200) report.readied++;
    return { id: orderId, token: customer.token };
  } catch (e) {
    report.errors++;
    return null;
  }
}

/** A single rider agent: pings its location, accepts offers, and delivers. */
async function riderLoop(rider: Rider, state: { running: boolean; deadline: number }): Promise<void> {
  while (state.running && Date.now() < state.deadline) {
    await ping(rider);

    // Wander when idle so positions keep moving.
    stepToward(rider.pos, rider.wander, 60);
    if (Math.random() < 0.1) rider.wander = { lat: cfg.near.lat + jitter(), lng: cfg.near.lng + jitter() };

    const offers = await api(`/api/riders/${rider.actor.id}/offers`, { token: rider.actor.token }).catch(() => null);
    const offer = offers?.body?.offers?.[0];
    if (offer) {
      await handleOffer(rider, offer, state);
      continue;
    }
    await sleep(cfg.pingMs);
  }
}

async function handleOffer(rider: Rider, offer: { offer_id: string; order_id: string }, state: { running: boolean; deadline: number }): Promise<void> {
  const acc = await api(`/api/riders/${rider.actor.id}/offers/${offer.offer_id}/accept`, {
    method: 'POST',
    token: rider.actor.token,
  });
  if (acc.status !== 200) return; // expired / taken / capacity - try next loop

  const orderId: string = acc.body?.order_id ?? offer.order_id;
  const winner: string = acc.body?.order?.rider_id ?? rider.actor.id;
  const existing = assignments.get(orderId);
  if (existing && existing !== winner) {
    report.doubleAssignments++;
    console.error(`[sim] DOUBLE ASSIGNMENT on ${orderId}: ${existing} vs ${winner}`);
  } else {
    assignments.set(orderId, winner);
    report.accepted++;
  }
  rider.accepted++;

  await api(`/api/orders/${orderId}/status`, { method: 'POST', token: rider.actor.token, body: { status: 'PICKED_UP' } });
  const order = await api(`/api/orders/${orderId}`, { token: rider.actor.token }).catch(() => null);
  const target = order?.body?.delivery ?? rider.wander;

  // Travel toward the customer while pinging, then complete.
  const t0 = Date.now();
  while (state.running && Date.now() - t0 < cfg.travelMs) {
    stepToward(rider.pos, target, 120);
    await ping(rider);
    await sleep(cfg.pingMs);
  }

  const done = await api(`/api/orders/${orderId}/status`, { method: 'POST', token: rider.actor.token, body: { status: 'DELIVERED' } });
  if (done.status === 200) {
    report.completed++;
    rider.completed++;
  }
}

async function ping(rider: Rider): Promise<void> {
  await api(`/api/riders/${rider.actor.id}/location`, {
    method: 'POST',
    token: rider.actor.token,
    body: { lat: rider.pos.lat, lng: rider.pos.lng },
  }).catch(() => undefined);
}

/** Poll orders until every one is DELIVERED (or CANCELLED), or the deadline hits. */
async function waitForDrain(
  placed: Array<{ id: string; token: string }>,
  state: { running: boolean; deadline: number },
): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  let lastLog = 0;
  while (Date.now() < state.deadline) {
    counts.DELIVERED = 0;
    counts.PENDING = 0;
    for (const entry of placed) {
      const res = await api(`/api/orders/${entry.id}`, { token: entry.token }).catch(() => null);
      if (!res || res.status !== 200) continue;
      const status = res.body.status as string;
      counts[status] = (counts[status] ?? 0) + 1;
      if (status !== 'DELIVERED' && status !== 'CANCELLED') counts.PENDING++;
    }
    if (Date.now() - lastLog > 5_000) {
      lastLog = Date.now();
      console.log(`[sim] released=${report.completed} remaining=${counts.PENDING} delivered=${counts.DELIVERED}`);
    }
    if (counts.PENDING === 0) break;
    await sleep(1_000);
  }
  return counts;
}

function printReport(counts: Record<string, number>, total: number): void {
  console.log('\n===== Tomato Live simulation report =====');
  console.log(`orders created        : ${report.created}`);
  console.log(`orders made READY     : ${report.readied}`);
  console.log(`offers accepted       : ${report.accepted}`);
  console.log(`orders delivered      : ${counts.DELIVERED ?? 0}`);
  console.log(`still undispatched    : ${counts.PENDING ?? 0}`);
  console.log(`double assignments    : ${report.doubleAssignments}`);
  console.log(`request errors        : ${report.errors}`);
  const undelivered = total - (counts.DELIVERED ?? 0);
  const ok = report.doubleAssignments === 0 && undelivered <= Math.ceil(total * 0.1);
  console.log(`result                : ${ok ? 'PASS' : 'FAIL'}`);
  console.log('=========================================\n');
}

function range(n: number): number[] {
  return Array.from({ length: n }, (_, i) => i);
}

/** Run `worker` over `items` with a fixed concurrency. */
async function pool<T>(items: T[], size: number, worker: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  const runners = Array.from({ length: Math.min(size, queue.length) }, async () => {
    while (queue.length > 0) {
      const item = queue.shift()!;
      await worker(item);
    }
  });
  await Promise.all(runners);
}

main().catch((e) => {
  console.error('[sim] fatal', e);
  process.exit(1);
});
