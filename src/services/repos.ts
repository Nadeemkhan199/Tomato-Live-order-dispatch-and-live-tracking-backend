import { db, OfferRow, OrderRow, RestaurantRow, RiderRow, UserRow } from '../db';

// ---- Orders ---------------------------------------------------------------

export function getOrderRow(id: string): OrderRow | undefined {
  return db.prepare('SELECT * FROM orders WHERE id = ?').get(id) as OrderRow | undefined;
}

export function getActiveOrdersForRider(riderId: string, at: number = Date.now()): OrderRow[] {
  return db
    .prepare(
      `SELECT * FROM orders WHERE rider_id = ? AND status IN ('READY','PICKED_UP') ORDER BY assigned_at ASC`,
    )
    .all(riderId) as OrderRow[];
}

/** Orders the rider is currently committed to (assigned but not delivered). */
export function activeOrderCount(riderId: string): number {
  const row = db
    .prepare(`SELECT COUNT(*) AS n FROM orders WHERE rider_id = ? AND status IN ('READY','PICKED_UP')`)
    .get(riderId) as { n: number };
  return row.n;
}

// ---- Offers ---------------------------------------------------------------

export function getOfferRow(id: string): OfferRow | undefined {
  return db.prepare('SELECT * FROM offers WHERE id = ?').get(id) as OfferRow | undefined;
}

export function listOffersForRider(riderId: string, status = 'PENDING'): OfferRow[] {
  return db
    .prepare('SELECT * FROM offers WHERE rider_id = ? AND status = ? ORDER BY created_at ASC')
    .all(riderId, status) as OfferRow[];
}

export function pendingOfferCount(riderId: string, at: number = Date.now()): number {
  const row = db
    .prepare(`SELECT COUNT(*) AS n FROM offers WHERE rider_id = ? AND status = 'PENDING' AND expires_at > ?`)
    .get(riderId, at) as { n: number };
  return row.n;
}

export function countOffersForOrder(orderId: string): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM offers WHERE order_id = ?').get(orderId) as { n: number };
  return row.n;
}

// ---- Restaurants ----------------------------------------------------------

export function getRestaurantRow(id: string): RestaurantRow | undefined {
  return db.prepare('SELECT * FROM restaurants WHERE id = ?').get(id) as RestaurantRow | undefined;
}

// ---- Riders ---------------------------------------------------------------

export function getRiderRow(id: string): RiderRow | undefined {
  return db.prepare('SELECT * FROM riders WHERE id = ?').get(id) as RiderRow | undefined;
}

// ---- Users ----------------------------------------------------------------

export function getUserRow(id: string): UserRow | undefined {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
}

export function getUserByEmail(email: string): UserRow | undefined {
  return db.prepare('SELECT * FROM users WHERE email = ?').get(email) as UserRow | undefined;
}
