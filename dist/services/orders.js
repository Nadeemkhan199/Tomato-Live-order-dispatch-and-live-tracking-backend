"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.serializeOrder = serializeOrder;
exports.logEvent = logEvent;
exports.getOrderEvents = getOrderEvents;
exports.getOrderOrThrow = getOrderOrThrow;
exports.createOrder = createOrder;
exports.updateStatus = updateStatus;
exports.setPaymentStatus = setPaymentStatus;
const config_1 = require("../config");
const db_1 = require("../db");
const errors_1 = require("../core/errors");
const ids_1 = require("../core/ids");
const bus_1 = require("./bus");
const repos_1 = require("./repos");
const BASE_DELIVERY_FEE_CENTS = 2500;
/** The order state machine. Any transition not listed here is illegal. */
const TRANSITIONS = {
    PLACED: [
        { to: 'ACCEPTED', roles: ['restaurant', 'admin'], requiresPaid: true },
        { to: 'CANCELLED', roles: ['customer', 'restaurant', 'admin'] },
    ],
    ACCEPTED: [
        { to: 'READY', roles: ['restaurant', 'admin'] },
        { to: 'CANCELLED', roles: ['customer', 'admin'] },
    ],
    READY: [
        { to: 'PICKED_UP', roles: ['rider', 'admin'], requiresAssignedRider: true },
        { to: 'CANCELLED', roles: ['admin'] },
    ],
    PICKED_UP: [{ to: 'DELIVERED', roles: ['rider', 'admin'], requiresAssignedRider: true }],
    DELIVERED: [],
    CANCELLED: [],
};
function serializeOrder(row) {
    return {
        id: row.id,
        status: row.status,
        payment_status: row.payment_status,
        customer_id: row.customer_id,
        restaurant_id: row.restaurant_id,
        rider_id: row.rider_id,
        items: JSON.parse(row.items),
        subtotal: row.subtotal_cents,
        delivery_fee: row.delivery_fee_cents,
        total: row.total_cents,
        currency: row.currency,
        delivery: { lat: row.delivery_lat, lng: row.delivery_lng },
        created_at: new Date(row.created_at).toISOString(),
        updated_at: new Date(row.updated_at).toISOString(),
        placed_at: new Date(row.placed_at).toISOString(),
        accepted_at: row.accepted_at ? new Date(row.accepted_at).toISOString() : null,
        ready_at: row.ready_at ? new Date(row.ready_at).toISOString() : null,
        assigned_at: row.assigned_at ? new Date(row.assigned_at).toISOString() : null,
        picked_up_at: row.picked_up_at ? new Date(row.picked_up_at).toISOString() : null,
        delivered_at: row.delivered_at ? new Date(row.delivered_at).toISOString() : null,
        cancelled_at: row.cancelled_at ? new Date(row.cancelled_at).toISOString() : null,
        cancel_reason: row.cancel_reason,
    };
}
function logEvent(orderId, type, payload = {}) {
    db_1.db.prepare('INSERT INTO order_events (order_id, type, payload, created_at) VALUES (?, ?, ?, ?)').run(orderId, type, JSON.stringify(payload), (0, ids_1.now)());
}
function getOrderEvents(orderId, limit = 100) {
    const rows = db_1.db
        .prepare('SELECT id, type, payload, created_at FROM order_events WHERE order_id = ? ORDER BY id ASC LIMIT ?')
        .all(orderId, limit);
    return rows.map((r) => ({
        id: r.id,
        type: r.type,
        payload: JSON.parse(r.payload),
        created_at: new Date(r.created_at).toISOString(),
    }));
}
function getOrderOrThrow(id) {
    const row = (0, repos_1.getOrderRow)(id);
    if (!row)
        throw errors_1.AppError.notFound(`Order ${id} not found`);
    return row;
}
function createOrder(customerId, input) {
    const subtotal = input.items.reduce((sum, i) => sum + i.qty * i.price_cents, 0);
    const baseFee = input.delivery_fee_cents ?? Math.round(BASE_DELIVERY_FEE_CENTS * config_1.config.surgeMultiplier);
    const total = subtotal + baseFee;
    const id = (0, ids_1.newId)('ord');
    const ts = (0, ids_1.now)();
    db_1.db.prepare(`INSERT INTO orders (
      id, customer_id, restaurant_id, status, payment_status, items,
      subtotal_cents, delivery_fee_cents, total_cents, currency,
      delivery_lat, delivery_lng, placed_at, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, customerId, input.restaurant_id, 'PLACED', 'pending', JSON.stringify(input.items), subtotal, baseFee, total, 'INR', input.delivery.lat, input.delivery.lng, ts, ts, ts);
    logEvent(id, 'PLACED', { total });
    emitChanged(id, 'NEW', 'PLACED');
    return getOrderOrThrow(id);
}
/**
 * Apply a state transition. Returns the updated order. Same-status calls are
 * treated as idempotent no-ops.
 */
function updateStatus(orderId, to, actor, reason) {
    const row = getOrderOrThrow(orderId);
    if (row.status === to)
        return { order: row, changed: false };
    const rule = TRANSITIONS[row.status].find((r) => r.to === to);
    if (!rule) {
        throw errors_1.AppError.conflict('invalid_transition', `Illegal transition ${row.status} -> ${to}`, { from: row.status, to });
    }
    if (!rule.roles.includes(actor.role)) {
        throw errors_1.AppError.forbidden(`Role ${actor.role} may not move order ${row.status} -> ${to}`);
    }
    if (rule.requiresPaid && row.payment_status !== 'paid') {
        throw errors_1.AppError.paymentRequired('Order must be paid before it can be accepted');
    }
    if (rule.requiresAssignedRider) {
        if (!row.rider_id)
            throw errors_1.AppError.conflict('no_rider_assigned', 'No rider is assigned to this order yet');
        if (actor.role === 'rider' && actor.id !== row.rider_id) {
            throw errors_1.AppError.forbidden('Only the assigned rider may perform this action');
        }
    }
    const ts = (0, ids_1.now)();
    const fields = ['status = ?', 'updated_at = ?'];
    const values = [to, ts];
    const stamp = {
        ACCEPTED: 'accepted_at',
        READY: 'ready_at',
        PICKED_UP: 'picked_up_at',
        DELIVERED: 'delivered_at',
        CANCELLED: 'cancelled_at',
    };
    if (stamp[to]) {
        fields.push(`${stamp[to]} = ?`);
        values.push(ts);
    }
    if (to === 'CANCELLED') {
        fields.push('cancel_reason = ?');
        values.push(reason ?? null);
    }
    values.push(orderId);
    // Conditional update keeps this atomic even under concurrent callers.
    const info = db_1.db.prepare(`UPDATE orders SET ${fields.join(', ')} WHERE id = ? AND status = ?`).run(...values, row.status);
    if (info.changes !== 1) {
        // Someone else moved the order first; re-read and reject.
        const fresh = getOrderOrThrow(orderId);
        throw errors_1.AppError.conflict('invalid_transition', `Order is now ${fresh.status}`, { from: fresh.status, to });
    }
    logEvent(orderId, to, reason ? { reason } : {});
    emitChanged(orderId, row.status, to);
    if (to === 'READY') {
        bus_1.bus.emit(bus_1.EVENTS.ORDER_READY, orderId);
    }
    if (to === 'CANCELLED') {
        bus_1.bus.emit(bus_1.EVENTS.ORDER_CANCELLED, orderId);
    }
    return { order: getOrderOrThrow(orderId), changed: true };
}
function emitChanged(orderId, from, to) {
    bus_1.bus.emit(bus_1.EVENTS.ORDER_CHANGED, { orderId, from, to });
}
function setPaymentStatus(orderId, status) {
    db_1.db.prepare('UPDATE orders SET payment_status = ?, updated_at = ? WHERE id = ?').run(status, (0, ids_1.now)(), orderId);
}
//# sourceMappingURL=orders.js.map