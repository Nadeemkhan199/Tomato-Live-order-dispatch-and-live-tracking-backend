import { config } from '../config';
import { db, OrderRow, OrderStatus, PaymentStatus } from '../db';
import { AppError } from '../core/errors';
import { newId, now } from '../core/ids';
import { Role } from '../core/auth';
import { bus, EVENTS } from './bus';
import { getOrderRow } from './repos';

export interface OrderItemInput {
  name: string;
  qty: number;
  price_cents: number;
}

export interface CreateOrderInput {
  restaurant_id: string;
  items: OrderItemInput[];
  delivery: { lat: number; lng: number };
  delivery_fee_cents?: number;
}

const BASE_DELIVERY_FEE_CENTS = 2500;

interface TransitionRule {
  to: OrderStatus;
  roles: Role[];
  requiresPaid?: boolean;
  requiresAssignedRider?: boolean;
}

/** The order state machine. Any transition not listed here is illegal. */
const TRANSITIONS: Record<OrderStatus, TransitionRule[]> = {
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

export function serializeOrder(row: OrderRow) {
  return {
    id: row.id,
    status: row.status,
    payment_status: row.payment_status,
    customer_id: row.customer_id,
    restaurant_id: row.restaurant_id,
    rider_id: row.rider_id,
    items: JSON.parse(row.items) as OrderItemInput[],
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

export function logEvent(orderId: string, type: string, payload: Record<string, unknown> = {}): void {
  db.prepare('INSERT INTO order_events (order_id, type, payload, created_at) VALUES (?, ?, ?, ?)').run(
    orderId,
    type,
    JSON.stringify(payload),
    now(),
  );
}

export function getOrderEvents(orderId: string, limit = 100) {
  const rows = db
    .prepare('SELECT id, type, payload, created_at FROM order_events WHERE order_id = ? ORDER BY id ASC LIMIT ?')
    .all(orderId, limit) as Array<{ id: number; type: string; payload: string; created_at: number }>;
  return rows.map((r) => ({
    id: r.id,
    type: r.type,
    payload: JSON.parse(r.payload) as Record<string, unknown>,
    created_at: new Date(r.created_at).toISOString(),
  }));
}

export function getOrderOrThrow(id: string): OrderRow {
  const row = getOrderRow(id);
  if (!row) throw AppError.notFound(`Order ${id} not found`);
  return row;
}

export function createOrder(customerId: string, input: CreateOrderInput): OrderRow {
  const subtotal = input.items.reduce((sum, i) => sum + i.qty * i.price_cents, 0);
  const baseFee = input.delivery_fee_cents ?? Math.round(BASE_DELIVERY_FEE_CENTS * config.surgeMultiplier);
  const total = subtotal + baseFee;
  const id = newId('ord');
  const ts = now();

  db.prepare(
    `INSERT INTO orders (
      id, customer_id, restaurant_id, status, payment_status, items,
      subtotal_cents, delivery_fee_cents, total_cents, currency,
      delivery_lat, delivery_lng, placed_at, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    id,
    customerId,
    input.restaurant_id,
    'PLACED',
    'pending',
    JSON.stringify(input.items),
    subtotal,
    baseFee,
    total,
    'INR',
    input.delivery.lat,
    input.delivery.lng,
    ts,
    ts,
    ts,
  );

  logEvent(id, 'PLACED', { total });
  emitChanged(id, 'NEW', 'PLACED');
  return getOrderOrThrow(id);
}

/**
 * Apply a state transition. Returns the updated order. Same-status calls are
 * treated as idempotent no-ops.
 */
export function updateStatus(
  orderId: string,
  to: OrderStatus,
  actor: { id: string; role: Role },
  reason?: string,
): { order: OrderRow; changed: boolean } {
  const row = getOrderOrThrow(orderId);

  if (row.status === to) return { order: row, changed: false };

  const rule = TRANSITIONS[row.status].find((r) => r.to === to);
  if (!rule) {
    throw AppError.conflict(
      'invalid_transition',
      `Illegal transition ${row.status} -> ${to}`,
      { from: row.status, to },
    );
  }
  if (!rule.roles.includes(actor.role)) {
    throw AppError.forbidden(`Role ${actor.role} may not move order ${row.status} -> ${to}`);
  }
  if (rule.requiresPaid && row.payment_status !== 'paid') {
    throw AppError.paymentRequired('Order must be paid before it can be accepted');
  }
  if (rule.requiresAssignedRider) {
    if (!row.rider_id) throw AppError.conflict('no_rider_assigned', 'No rider is assigned to this order yet');
    if (actor.role === 'rider' && actor.id !== row.rider_id) {
      throw AppError.forbidden('Only the assigned rider may perform this action');
    }
  }

  const ts = now();
  const fields: string[] = ['status = ?', 'updated_at = ?'];
  const values: unknown[] = [to, ts];
  const stamp: Partial<Record<OrderStatus, string>> = {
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
  const info = db.prepare(`UPDATE orders SET ${fields.join(', ')} WHERE id = ? AND status = ?`).run(...values, row.status);
  if (info.changes !== 1) {
    // Someone else moved the order first; re-read and reject.
    const fresh = getOrderOrThrow(orderId);
    throw AppError.conflict('invalid_transition', `Order is now ${fresh.status}`, { from: fresh.status, to });
  }

  logEvent(orderId, to, reason ? { reason } : {});
  emitChanged(orderId, row.status, to);

  if (to === 'READY') {
    bus.emit(EVENTS.ORDER_READY, orderId);
  }
  if (to === 'CANCELLED') {
    bus.emit(EVENTS.ORDER_CANCELLED, orderId);
  }

  return { order: getOrderOrThrow(orderId), changed: true };
}

function emitChanged(orderId: string, from: string, to: string): void {
  bus.emit(EVENTS.ORDER_CHANGED, { orderId, from, to });
}

export function setPaymentStatus(orderId: string, status: PaymentStatus): void {
  db.prepare('UPDATE orders SET payment_status = ?, updated_at = ? WHERE id = ?').run(status, now(), orderId);
}
