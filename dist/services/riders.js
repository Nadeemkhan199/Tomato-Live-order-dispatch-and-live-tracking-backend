"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ensureRider = ensureRider;
exports.isFresh = isFresh;
exports.ingestLocation = ingestLocation;
exports.refreshRiderStatus = refreshRiderStatus;
exports.offlineScan = offlineScan;
const config_1 = require("../config");
const db_1 = require("../db");
const errors_1 = require("../core/errors");
const ids_1 = require("../core/ids");
const geoStore_1 = require("../geo/geoStore");
const bus_1 = require("./bus");
const repos_1 = require("./repos");
function ensureRider(id, capacity = 2) {
    const ts = (0, ids_1.now)();
    db_1.db.prepare(`INSERT INTO riders (id, status, capacity, created_at, updated_at)
     VALUES (?, 'OFFLINE', ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET capacity = excluded.capacity, updated_at = excluded.updated_at`).run(id, capacity, ts, ts);
}
/** True when the rider pinged within the offline window. */
function isFresh(riderId, at = (0, ids_1.now)()) {
    const p = geoStore_1.geo.get(riderId);
    return !!p && at - p.ts <= config_1.config.riderOfflineSeconds * 1000;
}
/** High-frequency ingest path: memory-first, durable copy in SQLite. */
function ingestLocation(riderId, input) {
    const rider = (0, repos_1.getRiderRow)(riderId);
    if (!rider)
        throw errors_1.AppError.notFound(`Rider ${riderId} not found`);
    const ts = (0, ids_1.now)();
    geoStore_1.geo.update(riderId, input.lat, input.lng, ts);
    const revived = rider.status === 'OFFLINE' ? 'AVAILABLE' : rider.status;
    db_1.db.prepare(`UPDATE riders SET last_lat = ?, last_lng = ?, last_ping_at = ?, status = ?, updated_at = ? WHERE id = ?`).run(input.lat, input.lng, ts, revived, ts, riderId);
    bus_1.bus.emit(bus_1.EVENTS.RIDER_LOCATION, { riderId, lat: input.lat, lng: input.lng, ts });
    return { id: riderId, lat: input.lat, lng: input.lng, at: new Date(ts).toISOString(), status: revived };
}
/** Recompute a rider's status from committed work + freshness. */
function refreshRiderStatus(riderId) {
    const rider = (0, repos_1.getRiderRow)(riderId);
    if (!rider)
        return 'OFFLINE';
    const active = (0, repos_1.activeOrderCount)(riderId);
    const status = active > 0 ? 'ON_DELIVERY' : isFresh(riderId) ? 'AVAILABLE' : 'OFFLINE';
    if (rider.status !== status) {
        db_1.db.prepare('UPDATE riders SET status = ?, updated_at = ? WHERE id = ?').run(status, (0, ids_1.now)(), riderId);
    }
    return status;
}
/**
 * Mark riders silent for longer than the offline window as OFFLINE and drop them
 * from the geo index so dispatch stops offering them work.
 */
function offlineScan() {
    const cutoff = config_1.config.riderOfflineSeconds * 1000;
    const stale = geoStore_1.geo.stale(cutoff);
    const marked = [];
    for (const p of stale) {
        const rider = (0, repos_1.getRiderRow)(p.id);
        if (rider && rider.status !== 'OFFLINE') {
            db_1.db.prepare('UPDATE riders SET status = ?, updated_at = ? WHERE id = ?').run('OFFLINE', (0, ids_1.now)(), p.id);
            marked.push(p.id);
        }
        geoStore_1.geo.remove(p.id);
    }
    return marked;
}
//# sourceMappingURL=riders.js.map