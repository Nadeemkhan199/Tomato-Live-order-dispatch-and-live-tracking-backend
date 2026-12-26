import { config } from '../config';
import { db } from '../db';
import { AppError } from '../core/errors';
import { newId, now } from '../core/ids';
import { geo, haversineMeters } from '../geo/geoStore';
import { bus, EVENTS } from './bus';
import {
  activeOrderCount,
  countOffersForOrder,
  getActiveOrdersForRider,
  getOfferRow,
  getOrderRow,
  getRestaurantRow,
  getRiderRow,
  pendingOfferCount,
} from './repos';
import { isFresh, refreshRiderStatus } from './riders';
import { logEvent } from './orders';
import { logger } from '../core/logger';

const BATCH_RADIUS_M = 1500;
const MAX_DISPATCH_ROUNDS = 50;

// ---- Dispatch queue (durable, DB-backed) ----------------------------------

/** Enqueue a dispatch attempt for an order, without creating duplicates. */
export function scheduleDispatch(orderId: string, delayMs = 0): void {
  const existing = db
    .prepare(`SELECT id FROM dispatch_jobs WHERE order_id = ? AND status IN ('PENDING','IN_PROGRESS') LIMIT 1`)
    .get(orderId) as { id: string } | undefined;
  if (existing) return;

  const ts = now();
  db.prepare(
    `INSERT INTO dispatch_jobs (id, order_id, status, attempts, available_at, created_at, updated_at)
     VALUES (?, ?, 'PENDING', 0, ?, ?, ?)`,
  ).run(newId('job'), orderId, ts + delayMs, ts, ts);
}

// ---- Candidate selection ---------------------------------------------------

interface Candidate {
  id: string;
  distance_m: number;
  batchable: boolean;
}

function pickCandidates(orderId: string, restaurantLat: number, restaurantLng: number, orderDelivery: { lat: number; lng: number }): Candidate[] {
  const offered = new Set(
    (db.prepare('SELECT rider_id FROM offers WHERE order_id = ?').all(orderId) as Array<{ rider_id: string }>).map(
      (r) => r.rider_id,
    ),
  );

  // Surge expands the search net so we fill demand faster during peaks.
  const radius = config.dispatchRadiusM * (config.surgeMultiplier > 1 ? 1.5 : 1);
  const at = now();

  const near = geo.nearest(restaurantLat, restaurantLng, {
    radiusM: radius,
    limit: 50,
    filter: (riderId) => {
      if (offered.has(riderId)) return false;
      if (!isFresh(riderId, at)) return false;
      const rider = getRiderRow(riderId);
      if (!rider) return false;
      // A rider has a free slot if committed work + open offers < capacity.
      return activeOrderCount(riderId) + pendingOfferCount(riderId, at) < rider.capacity;
    },
  });

  return near.map((p) => {
    const rider = getRiderRow(p.id)!;
    const active = getActiveOrdersForRider(p.id, at);
    // Batching bonus: prefer a rider whose current drop-off is already near this
    // order's drop-off, so two orders ride one route.
    const batchable =
      active.length > 0 &&
      active.length < rider.capacity &&
      active.some((o) => haversineMeters(o.delivery_lat, o.delivery_lng, orderDelivery.lat, orderDelivery.lng) <= BATCH_RADIUS_M);
    return { id: p.id, distance_m: p.distance_m, batchable };
  });
}

function chooseCandidate(candidates: Candidate[]): Candidate | undefined {
  if (candidates.length === 0) return undefined;
  const nearest = candidates[0];
  const batchable = candidates.find((c) => c.batchable && c.distance_m <= nearest.distance_m * 1.5);
  return batchable ?? nearest;
}

// ---- Worker ----------------------------------------------------------------

export function runDispatchTick(): number {
  const jobs = db
    .prepare(`SELECT id, order_id, attempts FROM dispatch_jobs WHERE status = 'PENDING' AND available_at <= ? ORDER BY available_at ASC LIMIT 100`)
    .all(now()) as Array<{ id: string; order_id: string; attempts: number }>;

  let processed = 0;
  for (const job of jobs) {
    db.prepare(`UPDATE dispatch_jobs SET status = 'IN_PROGRESS', updated_at = ? WHERE id = ?`).run(now(), job.id);
    try {
      processJob(job.id, job.order_id, job.attempts);
      processed++;
    } catch (e) {
      logger.error('dispatch job failed', e instanceof Error ? e.message : e);
      db.prepare(`UPDATE dispatch_jobs SET status = 'FAILED', last_error = ?, updated_at = ? WHERE id = ?`).run(
        e instanceof Error ? e.message : String(e),
        now(),
        job.id,
      );
    }
  }
  return processed;
}

const RESERVED_JOB_STATUSES = new Set(['PENDING', 'IN_PROGRESS']);

function processJob(jobId: string, orderId: string, attempts: number): void {
  const order = getOrderRow(orderId);
  const finishJob = (status: string) =>
    db.prepare(`UPDATE dispatch_jobs SET status = ?, updated_at = ? WHERE id = ?`).run(status, now(), jobId);

  if (!order || order.status !== 'READY' || order.rider_id) {
    finishJob('DONE');
    return;
  }

  // An active offer is already out; the expiry handler will re-enqueue if needed.
  const activeOffer = db
    .prepare(`SELECT id FROM offers WHERE order_id = ? AND status = 'PENDING' AND expires_at > ? LIMIT 1`)
    .get(orderId, now()) as { id: string } | undefined;
  if (activeOffer) {
    finishJob('DONE');
    return;
  }

  const restaurant = getRestaurantRow(order.restaurant_id);
  if (!restaurant) {
    finishJob('FAILED');
    return;
  }

  // Give up after the dispatch TTL so jobs do not accumulate forever.
  if (order.ready_at && now() - order.ready_at > config.dispatchTtlSeconds * 1000) {
    logEvent(orderId, 'DISPATCH_EXHAUSTED', {});
    finishJob('FAILED');
    return;
  }

  const candidates = pickCandidates(orderId, restaurant.lat, restaurant.lng, {
    lat: order.delivery_lat,
    lng: order.delivery_lng,
  });
  const chosen = chooseCandidate(candidates);

  if (!chosen) {
    const wait = config.dispatchRetryMs;
    db.prepare(`UPDATE dispatch_jobs SET status = 'PENDING', attempts = ?, available_at = ?, updated_at = ? WHERE id = ?`).run(
      attempts + 1,
      now() + wait,
      now(),
      jobId,
    );
    return;
  }

  createOffer(orderId, chosen.id, chosen.distance_m, attempts);
  finishJob('DONE');
}

function createOffer(orderId: string, riderId: string, distanceM: number, round: number): void {
  const ts = now();
  const offerId = newId('off');
  db.prepare(
    `INSERT INTO offers (id, order_id, rider_id, status, distance_m, round, created_at, expires_at)
     VALUES (?, ?, ?, 'PENDING', ?, ?, ?, ?)`,
  ).run(offerId, orderId, riderId, distanceM, round, ts, ts + config.offerTtlSeconds * 1000);
  logEvent(orderId, 'OFFER_CREATED', { offer_id: offerId, rider_id: riderId, distance_m: Math.round(distanceM) });
  bus.emit(EVENTS.OFFER_CREATED, { offerId, orderId, riderId });
}

// ---- Offer expiry ----------------------------------------------------------

export function runExpiryTick(): number {
  const at = now();
  const expired = db
    .prepare(`SELECT id, order_id FROM offers WHERE status = 'PENDING' AND expires_at <= ? LIMIT 200`)
    .all(at) as Array<{ id: string; order_id: string }>;

  for (const offer of expired) {
    const info = db
      .prepare(`UPDATE offers SET status = 'EXPIRED', responded_at = ? WHERE id = ? AND status = 'PENDING'`)
      .run(at, offer.id);
    if (info.changes !== 1) continue; // someone accepted/declined in the meantime
    logEvent(offer.order_id, 'OFFER_EXPIRED', { offer_id: offer.id });
    const order = getOrderRow(offer.order_id);
    if (order && order.status === 'READY' && !order.rider_id) {
      scheduleDispatch(offer.order_id, config.dispatchRetryMs);
    }
  }
  return expired.length;
}

// ---- Rider responses -------------------------------------------------------

/**
 * Accept an offer. Runs as a single synchronous critical section, so two riders
 * racing for the same order cannot both win: the atomic UPDATE ... WHERE
 * rider_id IS NULL guarantees exactly one winner.
 */
export function acceptOffer(riderId: string, offerId: string) {
  const offer = getOfferRow(offerId);
  if (!offer) throw AppError.notFound(`Offer ${offerId} not found`);
  if (offer.rider_id !== riderId) throw AppError.forbidden('This offer does not belong to you');

  if (offer.status === 'ACCEPTED') {
    const order = getOrderRow(offer.order_id);
    if (order && order.rider_id === riderId) return { order, offer, idempotent: true };
    throw AppError.conflict('offer_not_pending', `Offer is ${offer.status}`);
  }
  if (offer.status !== 'PENDING') {
    throw AppError.conflict('offer_not_pending', `Offer is ${offer.status}`);
  }

  const ts = now();
  if (offer.expires_at <= ts) {
    db.prepare(`UPDATE offers SET status = 'EXPIRED', responded_at = ? WHERE id = ? AND status = 'PENDING'`).run(ts, offerId);
    scheduleDispatch(offer.order_id, config.dispatchRetryMs);
    throw AppError.conflict('offer_expired', 'Offer has expired and was reassigned');
  }

  const order = getOrderRow(offer.order_id);
  if (!order) throw AppError.notFound(`Order ${offer.order_id} not found`);
  if (order.status !== 'READY') {
    throw AppError.conflict('order_not_ready', `Order is ${order.status}`);
  }
  if (order.rider_id) {
    db.prepare(`UPDATE offers SET status = 'CANCELLED', responded_at = ? WHERE id = ? AND status = 'PENDING'`).run(ts, offerId);
    throw AppError.conflict('already_assigned', 'Another rider already accepted this order');
  }

  const rider = getRiderRow(riderId);
  if (!rider) throw AppError.notFound(`Rider ${riderId} not found`);
  if (activeOrderCount(riderId) >= rider.capacity) {
    db.prepare(`UPDATE offers SET status = 'DECLINED', responded_at = ? WHERE id = ? AND status = 'PENDING'`).run(ts, offerId);
    scheduleDispatch(offer.order_id, config.dispatchRetryMs);
    throw AppError.conflict('capacity_exceeded', `Rider is at capacity (${rider.capacity})`);
  }

  // The single atomic guard that guarantees no double assignment.
  const info = db
    .prepare(
      `UPDATE orders SET rider_id = ?, assigned_at = ?, updated_at = ?
       WHERE id = ? AND rider_id IS NULL AND status = 'READY'`,
    )
    .run(riderId, ts, ts, order.id);
  if (info.changes !== 1) {
    db.prepare(`UPDATE offers SET status = 'CANCELLED', responded_at = ? WHERE id = ? AND status = 'PENDING'`).run(ts, offerId);
    throw AppError.conflict('already_assigned', 'Another rider already accepted this order');
  }

  db.prepare(`UPDATE offers SET status = 'ACCEPTED', responded_at = ? WHERE id = ? AND status = 'PENDING'`).run(ts, offerId);
  // Defensively cancel any other open offers for this order.
  db.prepare(`UPDATE offers SET status = 'CANCELLED', responded_at = ? WHERE order_id = ? AND status = 'PENDING'`).run(ts, order.id);
  db.prepare(`UPDATE dispatch_jobs SET status = 'DONE', updated_at = ? WHERE order_id = ? AND status IN ('PENDING','IN_PROGRESS')`).run(ts, order.id);

  refreshRiderStatus(riderId);
  logEvent(order.id, 'RIDER_ASSIGNED', { rider_id: riderId, offer_id: offerId });
  bus.emit(EVENTS.ORDER_CHANGED, { orderId: order.id, from: 'READY', to: 'READY' });

  return { order: getOrderRow(order.id)!, offer: getOfferRow(offerId)!, idempotent: false };
}

export function declineOffer(riderId: string, offerId: string) {
  const offer = getOfferRow(offerId);
  if (!offer) throw AppError.notFound(`Offer ${offerId} not found`);
  if (offer.rider_id !== riderId) throw AppError.forbidden('This offer does not belong to you');
  if (offer.status !== 'PENDING') throw AppError.conflict('offer_not_pending', `Offer is ${offer.status}`);

  db.prepare(`UPDATE offers SET status = 'DECLINED', responded_at = ? WHERE id = ? AND status = 'PENDING'`).run(now(), offerId);
  logEvent(offer.order_id, 'OFFER_DECLINED', { offer_id: offerId, rider_id: riderId });
  scheduleDispatch(offer.order_id, config.dispatchRetryMs);
  return { ok: true };
}

/** Cancel all open offers for an order (used when an order is cancelled). */
export function cancelOffersForOrder(orderId: string): void {
  db.prepare(`UPDATE offers SET status = 'CANCELLED', responded_at = ? WHERE order_id = ? AND status = 'PENDING'`).run(now(), orderId);
  db.prepare(`UPDATE dispatch_jobs SET status = 'DONE', updated_at = ? WHERE order_id = ? AND status IN ('PENDING','IN_PROGRESS')`).run(now(), orderId);
}

// ---- Lifecycle -------------------------------------------------------------

let workerTimer: NodeJS.Timeout | undefined;
let expiryTimer: NodeJS.Timeout | undefined;
let listenersRegistered = false;

/** Wire the queue to domain events. Safe to call multiple times. */
export function registerDispatchListeners(): void {
  if (listenersRegistered) return;
  listenersRegistered = true;
  bus.on(EVENTS.ORDER_READY, (orderId: string) => scheduleDispatch(orderId));
  bus.on(EVENTS.ORDER_CANCELLED, (orderId: string) => cancelOffersForOrder(orderId));
}

export function startDispatchWorker(): void {
  registerDispatchListeners();
  if (workerTimer) return;
  workerTimer = setInterval(() => runDispatchTick(), 250);
  expiryTimer = setInterval(() => runExpiryTick(), 500);
  logger.info('dispatch worker started');
}

export function stopDispatchWorker(): void {
  if (workerTimer) clearInterval(workerTimer);
  if (expiryTimer) clearInterval(expiryTimer);
  workerTimer = undefined;
  expiryTimer = undefined;
}

export { MAX_DISPATCH_ROUNDS };
