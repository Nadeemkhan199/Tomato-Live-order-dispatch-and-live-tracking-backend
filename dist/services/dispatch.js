"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MAX_DISPATCH_ROUNDS = void 0;
exports.scheduleDispatch = scheduleDispatch;
exports.runDispatchTick = runDispatchTick;
exports.runExpiryTick = runExpiryTick;
exports.acceptOffer = acceptOffer;
exports.declineOffer = declineOffer;
exports.cancelOffersForOrder = cancelOffersForOrder;
exports.registerDispatchListeners = registerDispatchListeners;
exports.startDispatchWorker = startDispatchWorker;
exports.stopDispatchWorker = stopDispatchWorker;
const config_1 = require("../config");
const db_1 = require("../db");
const errors_1 = require("../core/errors");
const ids_1 = require("../core/ids");
const geoStore_1 = require("../geo/geoStore");
const bus_1 = require("./bus");
const repos_1 = require("./repos");
const riders_1 = require("./riders");
const orders_1 = require("./orders");
const logger_1 = require("../core/logger");
const BATCH_RADIUS_M = 1500;
const MAX_DISPATCH_ROUNDS = 50;
exports.MAX_DISPATCH_ROUNDS = MAX_DISPATCH_ROUNDS;
// ---- Dispatch queue (durable, DB-backed) ----------------------------------
/** Enqueue a dispatch attempt for an order, without creating duplicates. */
function scheduleDispatch(orderId, delayMs = 0) {
    const existing = db_1.db
        .prepare(`SELECT id FROM dispatch_jobs WHERE order_id = ? AND status IN ('PENDING','IN_PROGRESS') LIMIT 1`)
        .get(orderId);
    if (existing)
        return;
    const ts = (0, ids_1.now)();
    db_1.db.prepare(`INSERT INTO dispatch_jobs (id, order_id, status, attempts, available_at, created_at, updated_at)
     VALUES (?, ?, 'PENDING', 0, ?, ?, ?)`).run((0, ids_1.newId)('job'), orderId, ts + delayMs, ts, ts);
}
function pickCandidates(orderId, restaurantLat, restaurantLng, orderDelivery) {
    const offered = new Set(db_1.db.prepare('SELECT rider_id FROM offers WHERE order_id = ?').all(orderId).map((r) => r.rider_id));
    // Surge expands the search net so we fill demand faster during peaks.
    const radius = config_1.config.dispatchRadiusM * (config_1.config.surgeMultiplier > 1 ? 1.5 : 1);
    const at = (0, ids_1.now)();
    const near = geoStore_1.geo.nearest(restaurantLat, restaurantLng, {
        radiusM: radius,
        limit: 50,
        filter: (riderId) => {
            if (offered.has(riderId))
                return false;
            if (!(0, riders_1.isFresh)(riderId, at))
                return false;
            const rider = (0, repos_1.getRiderRow)(riderId);
            if (!rider)
                return false;
            // A rider has a free slot if committed work + open offers < capacity.
            return (0, repos_1.activeOrderCount)(riderId) + (0, repos_1.pendingOfferCount)(riderId, at) < rider.capacity;
        },
    });
    return near.map((p) => {
        const rider = (0, repos_1.getRiderRow)(p.id);
        const active = (0, repos_1.getActiveOrdersForRider)(p.id, at);
        // Batching bonus: prefer a rider whose current drop-off is already near this
        // order's drop-off, so two orders ride one route.
        const batchable = active.length > 0 &&
            active.length < rider.capacity &&
            active.some((o) => (0, geoStore_1.haversineMeters)(o.delivery_lat, o.delivery_lng, orderDelivery.lat, orderDelivery.lng) <= BATCH_RADIUS_M);
        return { id: p.id, distance_m: p.distance_m, batchable };
    });
}
function chooseCandidate(candidates) {
    if (candidates.length === 0)
        return undefined;
    const nearest = candidates[0];
    const batchable = candidates.find((c) => c.batchable && c.distance_m <= nearest.distance_m * 1.5);
    return batchable ?? nearest;
}
// ---- Worker ----------------------------------------------------------------
function runDispatchTick() {
    const jobs = db_1.db
        .prepare(`SELECT id, order_id, attempts FROM dispatch_jobs WHERE status = 'PENDING' AND available_at <= ? ORDER BY available_at ASC LIMIT 100`)
        .all((0, ids_1.now)());
    let processed = 0;
    for (const job of jobs) {
        db_1.db.prepare(`UPDATE dispatch_jobs SET status = 'IN_PROGRESS', updated_at = ? WHERE id = ?`).run((0, ids_1.now)(), job.id);
        try {
            processJob(job.id, job.order_id, job.attempts);
            processed++;
        }
        catch (e) {
            logger_1.logger.error('dispatch job failed', e instanceof Error ? e.message : e);
            db_1.db.prepare(`UPDATE dispatch_jobs SET status = 'FAILED', last_error = ?, updated_at = ? WHERE id = ?`).run(e instanceof Error ? e.message : String(e), (0, ids_1.now)(), job.id);
        }
    }
    return processed;
}
const RESERVED_JOB_STATUSES = new Set(['PENDING', 'IN_PROGRESS']);
function processJob(jobId, orderId, attempts) {
    const order = (0, repos_1.getOrderRow)(orderId);
    const finishJob = (status) => db_1.db.prepare(`UPDATE dispatch_jobs SET status = ?, updated_at = ? WHERE id = ?`).run(status, (0, ids_1.now)(), jobId);
    if (!order || order.status !== 'READY' || order.rider_id) {
        finishJob('DONE');
        return;
    }
    // An active offer is already out; the expiry handler will re-enqueue if needed.
    const activeOffer = db_1.db
        .prepare(`SELECT id FROM offers WHERE order_id = ? AND status = 'PENDING' AND expires_at > ? LIMIT 1`)
        .get(orderId, (0, ids_1.now)());
    if (activeOffer) {
        finishJob('DONE');
        return;
    }
    const restaurant = (0, repos_1.getRestaurantRow)(order.restaurant_id);
    if (!restaurant) {
        finishJob('FAILED');
        return;
    }
    // Give up after the dispatch TTL so jobs do not accumulate forever.
    if (order.ready_at && (0, ids_1.now)() - order.ready_at > config_1.config.dispatchTtlSeconds * 1000) {
        (0, orders_1.logEvent)(orderId, 'DISPATCH_EXHAUSTED', {});
        finishJob('FAILED');
        return;
    }
    const candidates = pickCandidates(orderId, restaurant.lat, restaurant.lng, {
        lat: order.delivery_lat,
        lng: order.delivery_lng,
    });
    const chosen = chooseCandidate(candidates);
    if (!chosen) {
        const wait = config_1.config.dispatchRetryMs;
        db_1.db.prepare(`UPDATE dispatch_jobs SET status = 'PENDING', attempts = ?, available_at = ?, updated_at = ? WHERE id = ?`).run(attempts + 1, (0, ids_1.now)() + wait, (0, ids_1.now)(), jobId);
        return;
    }
    createOffer(orderId, chosen.id, chosen.distance_m, attempts);
    finishJob('DONE');
}
function createOffer(orderId, riderId, distanceM, round) {
    const ts = (0, ids_1.now)();
    const offerId = (0, ids_1.newId)('off');
    db_1.db.prepare(`INSERT INTO offers (id, order_id, rider_id, status, distance_m, round, created_at, expires_at)
     VALUES (?, ?, ?, 'PENDING', ?, ?, ?, ?)`).run(offerId, orderId, riderId, distanceM, round, ts, ts + config_1.config.offerTtlSeconds * 1000);
    (0, orders_1.logEvent)(orderId, 'OFFER_CREATED', { offer_id: offerId, rider_id: riderId, distance_m: Math.round(distanceM) });
    bus_1.bus.emit(bus_1.EVENTS.OFFER_CREATED, { offerId, orderId, riderId });
}
// ---- Offer expiry ----------------------------------------------------------
function runExpiryTick() {
    const at = (0, ids_1.now)();
    const expired = db_1.db
        .prepare(`SELECT id, order_id FROM offers WHERE status = 'PENDING' AND expires_at <= ? LIMIT 200`)
        .all(at);
    for (const offer of expired) {
        const info = db_1.db
            .prepare(`UPDATE offers SET status = 'EXPIRED', responded_at = ? WHERE id = ? AND status = 'PENDING'`)
            .run(at, offer.id);
        if (info.changes !== 1)
            continue; // someone accepted/declined in the meantime
        (0, orders_1.logEvent)(offer.order_id, 'OFFER_EXPIRED', { offer_id: offer.id });
        const order = (0, repos_1.getOrderRow)(offer.order_id);
        if (order && order.status === 'READY' && !order.rider_id) {
            scheduleDispatch(offer.order_id, config_1.config.dispatchRetryMs);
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
function acceptOffer(riderId, offerId) {
    const offer = (0, repos_1.getOfferRow)(offerId);
    if (!offer)
        throw errors_1.AppError.notFound(`Offer ${offerId} not found`);
    if (offer.rider_id !== riderId)
        throw errors_1.AppError.forbidden('This offer does not belong to you');
    if (offer.status === 'ACCEPTED') {
        const order = (0, repos_1.getOrderRow)(offer.order_id);
        if (order && order.rider_id === riderId)
            return { order, offer, idempotent: true };
        throw errors_1.AppError.conflict('offer_not_pending', `Offer is ${offer.status}`);
    }
    if (offer.status !== 'PENDING') {
        throw errors_1.AppError.conflict('offer_not_pending', `Offer is ${offer.status}`);
    }
    const ts = (0, ids_1.now)();
    if (offer.expires_at <= ts) {
        db_1.db.prepare(`UPDATE offers SET status = 'EXPIRED', responded_at = ? WHERE id = ? AND status = 'PENDING'`).run(ts, offerId);
        scheduleDispatch(offer.order_id, config_1.config.dispatchRetryMs);
        throw errors_1.AppError.conflict('offer_expired', 'Offer has expired and was reassigned');
    }
    const order = (0, repos_1.getOrderRow)(offer.order_id);
    if (!order)
        throw errors_1.AppError.notFound(`Order ${offer.order_id} not found`);
    if (order.status !== 'READY') {
        throw errors_1.AppError.conflict('order_not_ready', `Order is ${order.status}`);
    }
    if (order.rider_id) {
        db_1.db.prepare(`UPDATE offers SET status = 'CANCELLED', responded_at = ? WHERE id = ? AND status = 'PENDING'`).run(ts, offerId);
        throw errors_1.AppError.conflict('already_assigned', 'Another rider already accepted this order');
    }
    const rider = (0, repos_1.getRiderRow)(riderId);
    if (!rider)
        throw errors_1.AppError.notFound(`Rider ${riderId} not found`);
    if ((0, repos_1.activeOrderCount)(riderId) >= rider.capacity) {
        db_1.db.prepare(`UPDATE offers SET status = 'DECLINED', responded_at = ? WHERE id = ? AND status = 'PENDING'`).run(ts, offerId);
        scheduleDispatch(offer.order_id, config_1.config.dispatchRetryMs);
        throw errors_1.AppError.conflict('capacity_exceeded', `Rider is at capacity (${rider.capacity})`);
    }
    // The single atomic guard that guarantees no double assignment.
    const info = db_1.db
        .prepare(`UPDATE orders SET rider_id = ?, assigned_at = ?, updated_at = ?
       WHERE id = ? AND rider_id IS NULL AND status = 'READY'`)
        .run(riderId, ts, ts, order.id);
    if (info.changes !== 1) {
        db_1.db.prepare(`UPDATE offers SET status = 'CANCELLED', responded_at = ? WHERE id = ? AND status = 'PENDING'`).run(ts, offerId);
        throw errors_1.AppError.conflict('already_assigned', 'Another rider already accepted this order');
    }
    db_1.db.prepare(`UPDATE offers SET status = 'ACCEPTED', responded_at = ? WHERE id = ? AND status = 'PENDING'`).run(ts, offerId);
    // Defensively cancel any other open offers for this order.
    db_1.db.prepare(`UPDATE offers SET status = 'CANCELLED', responded_at = ? WHERE order_id = ? AND status = 'PENDING'`).run(ts, order.id);
    db_1.db.prepare(`UPDATE dispatch_jobs SET status = 'DONE', updated_at = ? WHERE order_id = ? AND status IN ('PENDING','IN_PROGRESS')`).run(ts, order.id);
    (0, riders_1.refreshRiderStatus)(riderId);
    (0, orders_1.logEvent)(order.id, 'RIDER_ASSIGNED', { rider_id: riderId, offer_id: offerId });
    bus_1.bus.emit(bus_1.EVENTS.ORDER_CHANGED, { orderId: order.id, from: 'READY', to: 'READY' });
    return { order: (0, repos_1.getOrderRow)(order.id), offer: (0, repos_1.getOfferRow)(offerId), idempotent: false };
}
function declineOffer(riderId, offerId) {
    const offer = (0, repos_1.getOfferRow)(offerId);
    if (!offer)
        throw errors_1.AppError.notFound(`Offer ${offerId} not found`);
    if (offer.rider_id !== riderId)
        throw errors_1.AppError.forbidden('This offer does not belong to you');
    if (offer.status !== 'PENDING')
        throw errors_1.AppError.conflict('offer_not_pending', `Offer is ${offer.status}`);
    db_1.db.prepare(`UPDATE offers SET status = 'DECLINED', responded_at = ? WHERE id = ? AND status = 'PENDING'`).run((0, ids_1.now)(), offerId);
    (0, orders_1.logEvent)(offer.order_id, 'OFFER_DECLINED', { offer_id: offerId, rider_id: riderId });
    scheduleDispatch(offer.order_id, config_1.config.dispatchRetryMs);
    return { ok: true };
}
/** Cancel all open offers for an order (used when an order is cancelled). */
function cancelOffersForOrder(orderId) {
    db_1.db.prepare(`UPDATE offers SET status = 'CANCELLED', responded_at = ? WHERE order_id = ? AND status = 'PENDING'`).run((0, ids_1.now)(), orderId);
    db_1.db.prepare(`UPDATE dispatch_jobs SET status = 'DONE', updated_at = ? WHERE order_id = ? AND status IN ('PENDING','IN_PROGRESS')`).run((0, ids_1.now)(), orderId);
}
// ---- Lifecycle -------------------------------------------------------------
let workerTimer;
let expiryTimer;
let listenersRegistered = false;
/** Wire the queue to domain events. Safe to call multiple times. */
function registerDispatchListeners() {
    if (listenersRegistered)
        return;
    listenersRegistered = true;
    bus_1.bus.on(bus_1.EVENTS.ORDER_READY, (orderId) => scheduleDispatch(orderId));
    bus_1.bus.on(bus_1.EVENTS.ORDER_CANCELLED, (orderId) => cancelOffersForOrder(orderId));
}
function startDispatchWorker() {
    registerDispatchListeners();
    if (workerTimer)
        return;
    workerTimer = setInterval(() => runDispatchTick(), 250);
    expiryTimer = setInterval(() => runExpiryTick(), 500);
    logger_1.logger.info('dispatch worker started');
}
function stopDispatchWorker() {
    if (workerTimer)
        clearInterval(workerTimer);
    if (expiryTimer)
        clearInterval(expiryTimer);
    workerTimer = undefined;
    expiryTimer = undefined;
}
//# sourceMappingURL=dispatch.js.map