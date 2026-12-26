import crypto from 'crypto';

/** Base URL of the running Tomato Live server (override with BASE_URL). */
export const BASE = process.env.BASE_URL ?? `http://localhost:${process.env.PORT ?? 3000}`;

export interface ApiResult<T = any> {
  status: number;
  body: T;
}

export interface ApiOptions {
  method?: string;
  token?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

/** Tiny JSON client used by the simulator scripts. */
export async function api<T = any>(path: string, opts: ApiOptions = {}): Promise<ApiResult<T>> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(`${BASE}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });

  const text = await res.text();
  let body: any = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* leave as raw text */
  }
  return { status: res.status, body };
}

/** Build a provider-style X-Signature header for the payment webhook. */
export function signWebhook(
  payload: unknown,
  secret = process.env.PAYMENT_WEBHOOK_SECRET ?? 'whsec_aiopen_r2_test',
  t = Math.floor(Date.now() / 1000),
): string {
  const raw = Buffer.from(JSON.stringify(payload), 'utf8');
  const v1 = crypto.createHmac('sha256', secret).update(`${t}.${raw.toString('utf8')}`).digest('hex');
  return `t=${t},v1=${v1}`;
}

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Random jitter in degrees (~ up to 1.5km) around a point. */
export function jitter(): number {
  return (Math.random() - 0.5) * 0.03;
}

/** Move `pos` toward `target` by `meters`, mutating and returning `pos`. */
export function stepToward(
  pos: { lat: number; lng: number },
  target: { lat: number; lng: number },
  meters: number,
): { lat: number; lng: number } {
  const dLat = target.lat - pos.lat;
  const dLng = target.lng - pos.lng;
  const dist = Math.sqrt(dLat * dLat + dLng * dLng) * 111320; // rough meters
  if (dist <= meters || dist === 0) {
    pos.lat = target.lat;
    pos.lng = target.lng;
    return pos;
  }
  const ratio = meters / dist;
  pos.lat += dLat * ratio;
  pos.lng += dLng * ratio;
  return pos;
}
