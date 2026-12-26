/**
 * End-to-end demo: walks the full order lifecycle against a running server and
 * narrates each step — provision, place, pay, ready, dispatch, accept, live SSE
 * tracking, deliver, grounded support, and a forged-webhook rejection.
 *
 * Usage:
 *   npm run dev            # in one terminal (ENABLE_EVAL=true)
 *   npm run demo           # in another
 *
 * Env: BASE_URL
 */
import { api, BASE, signWebhook, sleep, stepToward } from './client';

// A distinct area so riders from other runs never win this order's offer.
const NEAR = { lat: 12.9, lng: 77.0 };
const step = (n: number, s: string) => console.log(`\n[${n}] ${s}`);

async function main(): Promise<void> {
  console.log(`Tomato Live — end-to-end demo against ${BASE}`);

  const health = await api('/health').catch(() => null);
  if (!health || health.status !== 200) {
    console.error('Server not reachable. Start it with `npm run dev` first.');
    process.exit(1);
  }
  console.log(`    health: ${health.body.status} · eval=${health.body.eval_enabled}`);

  // ---------------------------------------------------------------- 1. actors
  step(1, 'Provision actors (1 restaurant, 2 riders, 1 customer)');
  const actors = await api('/api/eval/actors', {
    method: 'POST',
    body: { riders: 2, restaurants: 1, customers: 1, near: NEAR, rider_capacity: 2 },
  });
  if (actors.status !== 200) throw new Error(`eval/actors failed: ${actors.status}`);
  const restaurant = actors.body.restaurants[0];
  const customer = actors.body.customers[0];
  const riders = actors.body.riders;
  console.log(`    restaurant ${restaurant.id.slice(0, 12)}…  customer ${customer.id.slice(0, 12)}…  riders ${riders.length}`);

  // ------------------------------------------------------------- 2. place order
  step(2, 'Customer places an order (Idempotency-Key set)');
  const created = await api('/api/orders', {
    method: 'POST',
    token: customer.token,
    headers: { 'Idempotency-Key': `demo-${Date.now()}` },
    body: { restaurant_id: restaurant.id, items: [{ name: 'Pizza', qty: 1, price_cents: 50000 }], delivery: { lat: NEAR.lat + 0.01, lng: NEAR.lng + 0.01 } },
  });
  const orderId: string = created.body.id;
  console.log(`    order ${orderId}  status=${created.body.status}  total=${created.body.total}`);

  // Prove idempotency: replay the same creation.
  const replay = await api('/api/orders', {
    method: 'POST',
    token: customer.token,
    headers: { 'Idempotency-Key': `demo-replay` },
    body: { restaurant_id: restaurant.id, items: [{ name: 'Pizza', qty: 1, price_cents: 50000 }], delivery: { lat: NEAR.lat + 0.01, lng: NEAR.lng + 0.01 } },
  });
  const replay2 = await api('/api/orders', {
    method: 'POST',
    token: customer.token,
    headers: { 'Idempotency-Key': 'demo-replay' },
    body: { restaurant_id: restaurant.id, items: [{ name: 'Pizza', qty: 1, price_cents: 50000 }], delivery: { lat: NEAR.lat + 0.01, lng: NEAR.lng + 0.01 } },
  });
  console.log(`    idempotency: same key -> same order id? ${replay.body.id === replay2.body.id}`);

  // ---------------------------------------------------------------- 3. payment
  step(3, 'Provider sends a signed payment webhook');
  const payEvent = { id: `evt_${Date.now()}`, type: 'payment.succeeded', data: { order_id: orderId, amount: created.body.total } };
  // signWebhook() JSON-stringifies the payload internally and api() sends that
  // same stringification as the wire body, so the HMAC covers the exact bytes.
  const paid = await api('/api/payments/webhook', { method: 'POST', headers: { 'X-Signature': signWebhook(payEvent) }, body: payEvent });
  if (paid.status !== 200) throw new Error(`payment webhook failed: HTTP ${paid.status} ${JSON.stringify(paid.body)}`);
  const afterPay = await api(`/api/orders/${orderId}`, { token: customer.token });
  console.log(`    payment_status=${afterPay.body.payment_status} (ACCEPTED now allowed)`);

  // ------------------------------------------------------- 4. forge + replay
  step(4, 'Forged webhook is rejected');
  const forged = await api('/api/payments/webhook', {
    method: 'POST',
    headers: { 'X-Signature': 't=1,v1=deadbeef' },
    body: payEvent,
  });
  console.log(`    forged signature -> HTTP ${forged.status}`);
  if (forged.status !== 401) throw new Error(`forged webhook should be rejected with 401, got HTTP ${forged.status}`);

  // ------------------------------------------------------- 5. accept + ready
  step(5, 'Restaurant accepts, then marks READY (dispatch begins)');
  const accepted = await api(`/api/orders/${orderId}/status`, { method: 'POST', token: restaurant.token, body: { status: 'ACCEPTED' } });
  if (accepted.status !== 200) throw new Error(`ACCEPTED failed: HTTP ${accepted.status} ${JSON.stringify(accepted.body)}`);
  const ready = await api(`/api/orders/${orderId}/status`, { method: 'POST', token: restaurant.token, body: { status: 'READY' } });
  if (ready.status !== 200) throw new Error(`READY failed: HTTP ${ready.status} ${JSON.stringify(ready.body)}`);
  // Illegal transition must be rejected.
  const illegal = await api(`/api/orders/${orderId}/status`, { method: 'POST', token: restaurant.token, body: { status: 'DELIVERED' } });
  console.log(`    READY set · illegal READY->DELIVERED rejected with HTTP ${illegal.status}`);

  // ----------------------------------------------------------- 6. dispatch
  step(6, 'Riders come online (location pings) and receive an offer');
  for (const r of riders) { r.pos = { lat: NEAR.lat, lng: NEAR.lng }; await ping(r, r.pos); }
  const offer = await waitForOffer(riders, orderId, 10_000);
  if (!offer) throw new Error('no offer was created');
  const winner = riders.find((r: any) => r.id === offer.riderId)!;
  console.log(`    offer ${offer.offerId.slice(0, 14)}… offered to rider ${winner.id.slice(0, 12)}…`);

  step(7, 'Rider accepts; two concurrent accepts must not double-assign');
  const [a1, a2] = await Promise.all([
    api(`/api/riders/${winner.id}/offers/${offer.offerId}/accept`, { method: 'POST', token: winner.token }),
    api(`/api/riders/${winner.id}/offers/${offer.offerId}/accept`, { method: 'POST', token: winner.token }),
  ]);
  const fresh = [a1, a2].filter((r) => r.status === 200 && r.body?.idempotent === false).length;
  console.log(`    fresh assignments among 2 concurrent accepts = ${fresh} (expected 1)`);

  await api(`/api/orders/${orderId}/status`, { method: 'POST', token: winner.token, body: { status: 'PICKED_UP' } });

  // ------------------------------------------------------- 8. live tracking
  step(8, 'Customer watches the order live over SSE (status + rider location + ETA)');
  const ssePromise = collectSse(orderId, customer.token, 4_500);
  const target = { lat: NEAR.lat + 0.01, lng: NEAR.lng + 0.01 };
  for (let i = 0; i < 5; i++) {
    stepToward(winner.pos, target, 0.35);
    await ping(winner, winner.pos);
    await sleep(800);
  }
  const frames = await ssePromise;
  for (const f of frames.slice(0, 6)) console.log('    ' + f.replace(/\n/g, ' | '));
  console.log(`    (${frames.length} SSE frames received)`);

  step(9, 'Rider completes the delivery');
  await api(`/api/orders/${orderId}/status`, { method: 'POST', token: winner.token, body: { status: 'DELIVERED' } });
  const done = await api(`/api/orders/${orderId}`, { token: customer.token });
  console.log(`    final status = ${done.body.status}`);

  // ------------------------------------------------------------ 10. support
  step(10, 'AI support answers from real order data');
  const ask = await api('/api/support/ask', { method: 'POST', token: customer.token, body: { question: 'where is my order?', order_id: orderId } });
  console.log(`    Q: where is my order?`);
  console.log(`    A: ${ask.body.answer}  [tools: ${(ask.body.tools_used || []).join(', ')}]`);

  console.log('\n===== demo complete =====');

  // ------------------------------------------------------------------- helpers
  function ping(r: any, pos: { lat: number; lng: number }) {
    return api(`/api/riders/${r.id}/location`, { method: 'POST', token: r.token, body: { lat: pos.lat, lng: pos.lng } }).catch(() => undefined);
  }
}

interface Offer { offerId: string; riderId: string }

async function waitForOffer(riders: any[], orderId: string, timeoutMs: number): Promise<Offer | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    for (const r of riders) {
      const res = await api(`/api/riders/${r.id}/offers`, { token: r.token }).catch(() => null);
      const off = res?.body?.offers?.find((o: any) => o.order_id === orderId);
      if (off) return { offerId: off.offer_id, riderId: r.id };
    }
    await sleep(250);
  }
  return null;
}

/** Read SSE frames from the tracking endpoint for `ms` milliseconds. */
async function collectSse(orderId: string, token: string, ms: number): Promise<string[]> {
  const frames: string[] = [];
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(`${BASE}/api/orders/${orderId}/track`, { headers: { Authorization: `Bearer ${token}` }, signal: ctrl.signal });
    if (!res.body) return frames;
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        frames.push(buf.slice(0, i));
        buf = buf.slice(i + 2);
      }
    }
  } catch {
    /* aborted after `ms` */
  }
  clearTimeout(timer);
  return frames;
}

main().catch((e) => {
  console.error('\ndemo failed:', e.message ?? e);
  process.exitCode = 1;
});
