import { config } from '../config';
import { db } from '../db';
import { AppError } from '../core/errors';
import { now } from '../core/ids';
import { geo } from '../geo/geoStore';
import { bus, EVENTS } from './bus';
import { activeOrderCount, getRiderRow } from './repos';

export function ensureRider(id: string, capacity = 2): void {
  const ts = now();
  db.prepare(
    `INSERT INTO riders (id, status, capacity, created_at, updated_at)
     VALUES (?, 'OFFLINE', ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET capacity = excluded.capacity, updated_at = excluded.updated_at`,
  ).run(id, capacity, ts, ts);
}

/** True when the rider pinged within the offline window. */
export function isFresh(riderId: string, at: number = now()): boolean {
  const p = geo.get(riderId);
  return !!p && at - p.ts <= config.riderOfflineSeconds * 1000;
}

export interface LocationInput {
  lat: number;
  lng: number;
}

/** High-frequency ingest path: memory-first, durable copy in SQLite. */
export function ingestLocation(riderId: string, input: LocationInput) {
  const rider = getRiderRow(riderId);
  if (!rider) throw AppError.notFound(`Rider ${riderId} not found`);

  const ts = now();
  geo.update(riderId, input.lat, input.lng, ts);
  const revived = rider.status === 'OFFLINE' ? 'AVAILABLE' : rider.status;
  db.prepare(
    `UPDATE riders SET last_lat = ?, last_lng = ?, last_ping_at = ?, status = ?, updated_at = ? WHERE id = ?`,
  ).run(input.lat, input.lng, ts, revived, ts, riderId);

  bus.emit(EVENTS.RIDER_LOCATION, { riderId, lat: input.lat, lng: input.lng, ts });
  return { id: riderId, lat: input.lat, lng: input.lng, at: new Date(ts).toISOString(), status: revived };
}

/** Recompute a rider's status from committed work + freshness. */
export function refreshRiderStatus(riderId: string): string {
  const rider = getRiderRow(riderId);
  if (!rider) return 'OFFLINE';
  const active = activeOrderCount(riderId);
  const status = active > 0 ? 'ON_DELIVERY' : isFresh(riderId) ? 'AVAILABLE' : 'OFFLINE';
  if (rider.status !== status) {
    db.prepare('UPDATE riders SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), riderId);
  }
  return status;
}

/**
 * Mark riders silent for longer than the offline window as OFFLINE and drop them
 * from the geo index so dispatch stops offering them work.
 */
export function offlineScan(): string[] {
  const cutoff = config.riderOfflineSeconds * 1000;
  const stale = geo.stale(cutoff);
  const marked: string[] = [];
  for (const p of stale) {
    const rider = getRiderRow(p.id);
    if (rider && rider.status !== 'OFFLINE') {
      db.prepare('UPDATE riders SET status = ?, updated_at = ? WHERE id = ?').run('OFFLINE', now(), p.id);
      marked.push(p.id);
    }
    geo.remove(p.id);
  }
  return marked;
}
