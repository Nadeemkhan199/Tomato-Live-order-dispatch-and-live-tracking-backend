/**
 * G1-style race harness. Hammers a single hot order with concurrent accepts to
 * prove the dispatch guard admits exactly one winner, blocks impostors, and
 * rejects a rider who accepts after the offer has already timed out.
 *
 * Usage:
 *   # start the server with ENABLE_EVAL=true, then:
 *   npm run simulate:race
 *
 * Env: BASE_URL, OFFER_TTL_SECONDS (must match the server), HAMMER=25
 */
import { api, BASE, signWebhook, sleep } from './client';

const cfg = {
  hammer: num('HAMMER', 25),
  offerTtlSeconds: num('OFFER_TTL_SECONDS', 30),
  // A distinct area so riders from other runs (e.g. the load simulator, whose
  // riders are still AVAILABLE for ~60s) are never the nearest candidate here.
  near: { lat: num('NEAR_LAT', 13.6), lng: num('NEAR_LNG', 78.2) },
  offerWaitMs: num('OFFER_WAIT_MS', 15_000),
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
}

let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, detail = ''): void {
  if (ok) {
    passed++;
    console.log(`  PASS  ${name}${detail ? ` (${detail})` : ''}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name}${detail ? ` (${detail})` : ''}`);
  }
}

async function main(): Promise<void> {
  console.log(`[race] target ${BASE}`);
  const actors = await api('/api/eval/actors', {
    method: 'POST',
    body: { riders: 5, restaurants: 1, customers: 1, near: cfg.near, rider_capacity: 2 },
  });
  if (actors.status !== 200) {
    console.error(`[race] cannot provision actors (${actors.status}). Is ENABLE_EVAL=true?`);
    process.exit(1);
  }
  const riders: Actor[] = actors.body.riders;
  const restaurant: Actor = actors.body.restaurants[0];
  const customer: Actor = actors.body.customers[0];

  await scenarioSingleWinner(riders, restaurant, customer, 1);
  await scenarioLateAccept(riders, restaurant, customer, 2);

  console.log(`\n[race] ${passed} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

/** Fire many concurrent accepts for one offer; exactly one must win. */
async function scenarioSingleWinner(riders: Actor[], restaurant: Actor, customer: Actor, seq: number): Promise<void> {
  console.log('\n[race] scenario 1: concurrent accepts for one offer');
  const order = await readyOrder(restaurant, customer, seq);
  if (!order) {
    check('order reached READY', false);
    return;
  }

  const offer = await waitForOffer(riders, order.id, cfg.offerWaitMs);
  if (!offer) {
    check('an offer was created', false);
    return;
  }
  const owner = riders.find((r) => r.id === offer.riderId)!;
  console.log(`  offer ${offer.offerId} -> rider ${owner.id}`);

  const results = await Promise.all(
    Array.from({ length: cfg.hammer }, () =>
      api(`/api/riders/${owner.id}/offers/${offer.offerId}/accept`, { method: 'POST', token: owner.token }),
    ),
  );
  const fresh = results.filter((r) => r.status === 200 && r.body?.idempotent === false).length;
  const idempotent = results.filter((r) => r.status === 200 && r.body?.idempotent === true).length;
  const conflicts = results.filter((r) => r.status === 409).length;
  const serverErrors = results.filter((r) => r.status >= 500).length;

  check('exactly one fresh assignment', fresh === 1, `fresh=${fresh}`);
  check('no server errors', serverErrors === 0, `5xx=${serverErrors}`);
  check('other calls were idempotent or rejected', fresh + idempotent + conflicts === cfg.hammer, `idem=${idempotent} conflict=${conflicts}`);

  const final = await api(`/api/orders/${order.id}`, { token: customer.token });
  check('order has exactly the winning rider', final.body?.rider_id === owner.id, `rider_id=${final.body?.rider_id}`);

  // Impostors: riders who do not own the offer must not be able to accept it.
  const impostor = riders.find((r) => r.id !== owner.id)!;
  const impostorRes = await api(`/api/riders/${impostor.id}/offers/${offer.offerId}/accept`, { method: 'POST', token: impostor.token });
  check('impostor rider is rejected', impostorRes.status === 403 || impostorRes.status === 409, `status=${impostorRes.status}`);

  const after = await api(`/api/orders/${order.id}`, { token: customer.token });
  check('order still belongs to the winner', after.body?.rider_id === owner.id, `rider_id=${after.body?.rider_id}`);
}

/** Accept after the offer TTL: must be rejected and the order reoffered. */
async function scenarioLateAccept(riders: Actor[], restaurant: Actor, customer: Actor, seq: number): Promise<void> {
  console.log('\n[race] scenario 2: accept after the offer timed out');
  const order = await readyOrder(restaurant, customer, seq);
  if (!order) {
    check('order reached READY', false);
    return;
  }

  const offer = await waitForOffer(riders, order.id, cfg.offerWaitMs);
  if (!offer) {
    check('an offer was created', false);
    return;
  }
  const owner = riders.find((r) => r.id === offer.riderId)!;

  const waitMs = (cfg.offerTtlSeconds + 3) * 1000;
  console.log(`  waiting ${Math.round(waitMs / 1000)}s for the offer to expire...`);
  await sleep(waitMs);

  const late = await api(`/api/riders/${owner.id}/offers/${offer.offerId}/accept`, { method: 'POST', token: owner.token });
  check('late accept is rejected (409)', late.status === 409, `status=${late.status} code=${late.body?.error?.code}`);

  const final = await api(`/api/orders/${order.id}`, { token: customer.token });
  check('expired rider did NOT get the order', final.body?.rider_id !== owner.id, `rider_id=${final.body?.rider_id}`);
}

/** Create + pay + accept + ready an order, returning it once READY. */
async function readyOrder(restaurant: Actor, customer: Actor, seq: number): Promise<{ id: string; total: number } | null> {
  const created = await api('/api/orders', {
    method: 'POST',
    token: customer.token,
    headers: { 'Idempotency-Key': `race-${seq}-${Date.now()}` },
    body: {
      restaurant_id: restaurant.id,
      items: [{ name: 'Burger', qty: 1, price_cents: 30000 }],
      delivery: { lat: cfg.near.lat + 0.01, lng: cfg.near.lng + 0.01 },
    },
  });
  if (created.status !== 201) return null;
  const orderId = created.body.id as string;

  const payload = { id: `evt_race_${seq}_${Date.now()}`, type: 'payment.succeeded', data: { order_id: orderId, amount: created.body.total } };
  const { signWebhook } = await import('./client');
  await api('/api/payments/webhook', { method: 'POST', headers: { 'X-Signature': signWebhook(payload) }, body: payload });

  await api(`/api/orders/${orderId}/status`, { method: 'POST', token: restaurant.token, body: { status: 'ACCEPTED' } });
  await api(`/api/orders/${orderId}/status`, { method: 'POST', token: restaurant.token, body: { status: 'READY' } });
  return { id: orderId, total: created.body.total };
}

/** Poll every rider's open offers until the order's offer shows up. */
async function waitForOffer(riders: Actor[], orderId: string, timeoutMs: number): Promise<{ offerId: string; riderId: string } | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const rider of riders) {
      const res = await api(`/api/riders/${rider.id}/offers`, { token: rider.token }).catch(() => null);
      const offer = res?.body?.offers?.find((o: any) => o.order_id === orderId);
      if (offer) return { offerId: offer.offer_id, riderId: rider.id };
    }
    await sleep(250);
  }
  return null;
}

main().catch((e) => {
  console.error('[race] fatal', e);
  process.exit(1);
});
