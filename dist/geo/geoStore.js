"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.geo = exports.GeoStore = void 0;
exports.haversineMeters = haversineMeters;
const EARTH_RADIUS_M = 6_371_000;
function haversineMeters(lat1, lng1, lat2, lng2) {
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}
/**
 * In-memory spatial index for rider locations.
 *
 * Writes are O(1): the rider is moved between hash-grid cells. Nearest queries
 * only scan the cells intersecting the search bounding box, so a query touches
 * a handful of neighbours instead of every rider in the fleet.
 *
 * This is the "similar" alternative to Redis GEO / PostGIS called for in the
 * brief: a bucketed grid with exact haversine refinement. Because location
 * pings are the highest-volume write path, keeping them in process memory (with
 * a durable copy in SQLite) keeps ingest cheap.
 */
class GeoStore {
    constructor() {
        this.points = new Map();
        this.grid = new Map();
    }
    cellKey(lat, lng) {
        const c = GeoStore.CELL_DEG;
        return `${Math.floor(lat / c)}:${Math.floor(lng / c)}`;
    }
    update(id, lat, lng, ts = Date.now()) {
        const existing = this.points.get(id);
        if (existing) {
            const oldKey = this.cellKey(existing.lat, existing.lng);
            const newKey = this.cellKey(lat, lng);
            if (oldKey !== newKey) {
                this.grid.get(oldKey)?.delete(id);
                this.addToCell(newKey, id);
            }
            existing.lat = lat;
            existing.lng = lng;
            existing.ts = ts;
            return;
        }
        this.points.set(id, { id, lat, lng, ts });
        this.addToCell(this.cellKey(lat, lng), id);
    }
    addToCell(key, id) {
        let cell = this.grid.get(key);
        if (!cell) {
            cell = new Set();
            this.grid.set(key, cell);
        }
        cell.add(id);
    }
    remove(id) {
        const p = this.points.get(id);
        if (!p)
            return;
        this.grid.get(this.cellKey(p.lat, p.lng))?.delete(id);
        this.points.delete(id);
    }
    get(id) {
        return this.points.get(id);
    }
    /** Returns candidates sorted by distance ascending, within `radiusM`. */
    nearest(lat, lng, opts) {
        const { radiusM, limit, filter } = opts;
        const c = GeoStore.CELL_DEG;
        const dLat = radiusM / 111_320;
        const dLng = radiusM / (111_320 * Math.max(0.01, Math.cos((lat * Math.PI) / 180)));
        const minI = Math.floor((lat - dLat) / c);
        const maxI = Math.floor((lat + dLat) / c);
        const minJ = Math.floor((lng - dLng) / c);
        const maxJ = Math.floor((lng + dLng) / c);
        const results = [];
        for (let i = minI; i <= maxI; i++) {
            for (let j = minJ; j <= maxJ; j++) {
                const cell = this.grid.get(`${i}:${j}`);
                if (!cell)
                    continue;
                for (const id of cell) {
                    if (filter && !filter(id))
                        continue;
                    const p = this.points.get(id);
                    if (!p)
                        continue;
                    const d = haversineMeters(lat, lng, p.lat, p.lng);
                    if (d <= radiusM)
                        results.push({ ...p, distance_m: d });
                }
            }
        }
        results.sort((a, b) => a.distance_m - b.distance_m);
        return typeof limit === 'number' ? results.slice(0, limit) : results;
    }
    /** Ids whose last update is older than `maxAgeMs` (used for offline detection). */
    stale(maxAgeMs, at = Date.now()) {
        const out = [];
        for (const p of this.points.values())
            if (at - p.ts > maxAgeMs)
                out.push(p);
        return out;
    }
    size() {
        return this.points.size;
    }
    clear() {
        this.points.clear();
        this.grid.clear();
    }
}
exports.GeoStore = GeoStore;
GeoStore.CELL_DEG = 0.02; // ~2.2 km at the equator
exports.geo = new GeoStore();
//# sourceMappingURL=geoStore.js.map