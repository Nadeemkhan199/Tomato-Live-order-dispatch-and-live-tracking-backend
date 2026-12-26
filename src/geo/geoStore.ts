const EARTH_RADIUS_M = 6_371_000;

export function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

export interface GeoPoint {
  id: string;
  lat: number;
  lng: number;
  ts: number;
}

export interface NearestOptions {
  radiusM: number;
  limit?: number;
  /** Optional predicate to post-filter candidates (e.g. availability). */
  filter?: (id: string) => boolean;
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
export class GeoStore {
  private points = new Map<string, GeoPoint>();
  private grid = new Map<string, Set<string>>();
  private static CELL_DEG = 0.02; // ~2.2 km at the equator

  private cellKey(lat: number, lng: number): string {
    const c = GeoStore.CELL_DEG;
    return `${Math.floor(lat / c)}:${Math.floor(lng / c)}`;
  }

  update(id: string, lat: number, lng: number, ts: number = Date.now()): void {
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

  private addToCell(key: string, id: string): void {
    let cell = this.grid.get(key);
    if (!cell) {
      cell = new Set();
      this.grid.set(key, cell);
    }
    cell.add(id);
  }

  remove(id: string): void {
    const p = this.points.get(id);
    if (!p) return;
    this.grid.get(this.cellKey(p.lat, p.lng))?.delete(id);
    this.points.delete(id);
  }

  get(id: string): GeoPoint | undefined {
    return this.points.get(id);
  }

  /** Returns candidates sorted by distance ascending, within `radiusM`. */
  nearest(lat: number, lng: number, opts: NearestOptions): Array<GeoPoint & { distance_m: number }> {
    const { radiusM, limit, filter } = opts;
    const c = GeoStore.CELL_DEG;
    const dLat = radiusM / 111_320;
    const dLng = radiusM / (111_320 * Math.max(0.01, Math.cos((lat * Math.PI) / 180)));
    const minI = Math.floor((lat - dLat) / c);
    const maxI = Math.floor((lat + dLat) / c);
    const minJ = Math.floor((lng - dLng) / c);
    const maxJ = Math.floor((lng + dLng) / c);

    const results: Array<GeoPoint & { distance_m: number }> = [];
    for (let i = minI; i <= maxI; i++) {
      for (let j = minJ; j <= maxJ; j++) {
        const cell = this.grid.get(`${i}:${j}`);
        if (!cell) continue;
        for (const id of cell) {
          if (filter && !filter(id)) continue;
          const p = this.points.get(id);
          if (!p) continue;
          const d = haversineMeters(lat, lng, p.lat, p.lng);
          if (d <= radiusM) results.push({ ...p, distance_m: d });
        }
      }
    }
    results.sort((a, b) => a.distance_m - b.distance_m);
    return typeof limit === 'number' ? results.slice(0, limit) : results;
  }

  /** Ids whose last update is older than `maxAgeMs` (used for offline detection). */
  stale(maxAgeMs: number, at: number = Date.now()): GeoPoint[] {
    const out: GeoPoint[] = [];
    for (const p of this.points.values()) if (at - p.ts > maxAgeMs) out.push(p);
    return out;
  }

  size(): number {
    return this.points.size;
  }

  clear(): void {
    this.points.clear();
    this.grid.clear();
  }
}

export const geo = new GeoStore();
