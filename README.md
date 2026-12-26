# Tomato Live

Order dispatch, live tracking, payments and grounded AI support backend for a
food-delivery marketplace (50,000 orders/day in one city).

When an order is marked `READY`, the nearest available rider must be assigned
within seconds. No order may go to two riders, no rider may exceed their
capacity, and customers must watch the rider move live with an updating ETA.

The API is the product — a frontend is optional.

- **One deployable**, clear modules (`src/routes`, `src/services`, `src/geo`,
  `src/realtime`, `src/db`).
- **Dispatch runs in a background worker** driven by a durable DB-backed queue —
  never inside the HTTP request.
- **Location pings** are written to an in-memory spatial grid (the Redis-GEO
  equivalent) plus a durable SQLite copy.
- **Realtime tracking** is delivered over **Server-Sent Events (SSE)**.
- OpenAPI docs at **`/docs`** (raw spec at `/openapi.json`).

---

## Quick start

```bash
npm install
cp .env.example .env          # then edit as needed
npm run dev                   # http://localhost:3000  (docs at /docs)
```

Production:

```bash
npm run build && npm start
```

Docker:

```bash
docker build -t tomato-live .
docker run -p 3000:3000 -e ENABLE_EVAL=true \
  -e PAYMENT_WEBHOOK_SECRET=whsec_aiopen_r2_test \
  -e JWT_SECRET=$(openssl rand -hex 32) tomato-live
```

### Deployment settings the graders depend on

| Setting | Value | Why |
| --- | --- | --- |
| `ENABLE_EVAL` | `true` | Enables the `POST /api/eval/actors` test hook. |
| `PAYMENT_WEBHOOK_SECRET` | `whsec_aiopen_r2_test` | Lets tests sign payment webhooks. |
| `JWT_SECRET` | any strong secret | Signs auth + actor tokens. |
| `DB_PATH` | a persistent path (e.g. `./data/tomato.db`) or `:memory:` | Storage. |

> The GitHub repo must be **public**.

---

## Frontend: ops dashboard

The server also serves a zero-build ops + tracking dashboard from `/public`
(open **`http://localhost:3000/`**). It talks to the same API that is under test:

- **Provision fleet** — calls `POST /api/eval/actors` (needs `ENABLE_EVAL=true`).
- **New order** — creates an order, signs + sends a payment webhook, then drives
  it `ACCEPTED → READY` so the dispatch worker assigns a rider.
- **Riders live** — browser-side rider agents ping `POST /api/riders/:id/location`
  every ~2.5s, poll `GET /api/riders/:id/offers`, accept, and complete deliveries.
- **Live map** — a real **Google Map** (riders, restaurants and the selected
  order's drop-off, updated as pings arrive). Enabled by setting
  `GOOGLE_MAPS_API_KEY`; without a key the dashboard falls back to a built-in
  canvas map so it always works.
- **Live tracking** — subscribes to `GET /api/orders/:id/track` (SSE, read via
  `fetch` streaming so the `Authorization` header can be set) and renders status,
  stage, ETA and a frame log.
- **Auto demo** — places one order every 4s to keep the map busy.

It is plain HTML/CSS/JS (no bundler). The payment step signs the webhook with the
default test secret in `public/app.js`; if you change `PAYMENT_WEBHOOK_SECRET`,
update that constant.

---

## Architecture

```
                 ┌──────────── HTTP (Express) ─────────────┐
 customer ──►    │  /api/orders  /api/riders  /api/payments │
 restaurant ─►   │  /api/support  /api/eval  /docs          │
 rider ──►       └───────────────┬──────────────────────────┘
                                │ (never blocks on dispatch)
                    ┌───────────▼───────────┐      ┌──────────────────┐
                    │  Order state machine   │      │  Event bus       │
                    │  + idempotency keys    │─────►│  ORDER_READY ... │
                    └───────────┬───────────┘      └────────┬─────────┘
                                │ writes                    │ subscribes
                    ┌───────────▼───────────┐      ┌────────▼─────────┐
                    │  SQLite (durable)      │◄─────│ Dispatch worker  │
                    │  orders, offers,       │      │ (queue poll loop)│
                    │  dispatch_jobs, events │      └────────┬─────────┘
                    └───────────────────────┘               │ nearest()
                                                            │
                                     ┌──────────────────────▼───────────┐
                                     │ GeoStore (in-memory spatial grid) │
                                     │ riders ping every ~5s            │
                                     └──────────────────────────────────┘
                                                            │
                            ┌───────────────────────────────▼──────────┐
                            │ Realtime hub (SSE)  snapshot/status/loc/eta│
                            └───────────────────────────────────────────┘
```

| Module | Responsibility |
| --- | --- |
| `src/routes/*` | HTTP surface + Zod validation, one error format. |
| `src/services/orders.ts` | Order state machine, idempotent creation, audit events. |
| `src/services/dispatch.ts` | Durable queue, offer creation/expiry, atomic accept, batching, surge. |
| `src/services/riders.ts` | Location ingestion, freshness, offline detection. |
| `src/services/payments.ts` | HMAC webhook verification + idempotent processing. |
| `src/services/support.ts` | Grounded tool-calling Q&A + delay classification. |
| `src/geo/geoStore.ts` | Hash-grid spatial index: `update` / `nearest` / `stale`. |
| `src/realtime/*` | SSE hub, ETA computation, DB→hub tracker. |
| `src/db/index.ts` | Schema + driver abstraction (`better-sqlite3` or built-in `node:sqlite`). |
| `public/*` | Zero-build ops dashboard (HTML/CSS/JS) served at `/`. |

---

## API contract

All routes are under `/api`. Auth is `Authorization: Bearer <JWT>`.
Errors share one shape:

```json
{ "error": { "code": "conflict_code", "message": "human readable", "details": {} } }
```

Status codes: `400` validation, `401` unauthenticated/invalid signature,
`402` payment required, `403` forbidden, `404` not found, `409` state/conflict,
`429` rate limited.

### Auth

| Method | Path | Notes |
| --- | --- | --- |
| `POST` | `/api/auth/register` | `{ role, name?, email, password }` → `{ token, user }`. Roles: `customer`, `restaurant`, `rider`, `admin`. Admin registration closes once one admin exists. |
| `POST` | `/api/auth/login` | `{ email, password }` → `{ token, user }`. |
| `GET` | `/api/auth/me` | Current user. |

### Orders

| Method | Path | Notes |
| --- | --- | --- |
| `POST` | `/api/orders` | **Requires `Idempotency-Key` header.** Create an order. |
| `POST` | `/api/orders/:id/status` | Advance the state machine `{ status, reason? }`. |
| `GET` | `/api/orders/:id` | Full order snapshot. |
| `GET` | `/api/orders/:id/events` | Audit trail of state transitions. |
| `GET` | `/api/orders/:id/track` | **SSE** live tracking stream. |

Create an order:

```http
POST /api/orders
Authorization: Bearer <customer JWT>
Idempotency-Key: 7f1c-...
Content-Type: application/json

{
  "restaurant_id": "rest_...",
  "items": [{ "name": "Pizza", "qty": 1, "price_cents": 50000 }],
  "delivery": { "lat": 12.975, "lng": 77.6 }
}
```

Response — `id`, `status` and `total` are always present:

```json
{
  "id": "ord_1a2b",
  "status": "PLACED",
  "payment_status": "pending",
  "total": 52500,
  "currency": "INR",
  "items": [{ "name": "Pizza", "qty": 1, "price_cents": 50000 }],
  "delivery": { "lat": 12.975, "lng": 77.6 }
}
```

Replaying the same `Idempotency-Key` with the **same body** returns the original
order (header `Idempotency-Replayed: true`); reusing the key with a **different
body** is a `409` conflict.

### Riders

| Method | Path | Notes |
| --- | --- | --- |
| `POST` | `/api/riders/:id/location` | `{ lat, lng }` — expected every ~5s. Revives OFFLINE riders. |
| `GET` | `/api/riders/:id/offers` | `{ offers: [{ offer_id, order_id, ... }] }` (open offers; `?all=1` for all). |
| `POST` | `/api/riders/:id/offers/:offerId/accept` | Idempotent, atomic claim. |
| `POST` | `/api/riders/:id/offers/:offerId/decline` | Immediate next-rider dispatch. |

### Payments

`POST /api/payments/webhook` — signed by the mock provider.

```http
X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
```

```json
{ "id": "evt_1", "type": "payment.succeeded", "data": { "order_id": "ord_1a2b", "amount": 52500 } }
```

`200` on success or idempotent replay; `401` for a forged/tampered signature;
`400` for a stale (`t` outside tolerance) or malformed request.

### Support (AI)

| Method | Path | Notes |
| --- | --- | --- |
| `POST` | `/api/support/ask` | `{ question, order_id? }` → grounded answer + `tools_used`. |
| `POST` | `/api/support/classify-delay` | Ops/admin: `{ order_id }` → delay classification. |

### Eval / test hooks

`POST /api/eval/actors` (requires `ENABLE_EVAL=true`):

```json
{ "riders": 100, "restaurants": 5, "customers": 200,
  "near": { "lat": 12.9716, "lng": 77.5946 }, "rider_capacity": 2 }
```

→

```json
{ "riders": [{ "id": "...", "token": "...", "capacity": 2 }],
  "restaurants": [{ "id": "...", "token": "..." }],
  "customers": [{ "id": "...", "token": "..." }] }
```

Riders are provisioned online and available at `near`. Tokens are valid JWTs.

---

## Order state machine

```
PLACED ──(paid, restaurant)──► ACCEPTED ──(restaurant)──► READY
   │                              │                         │
   │ cancel                       │ cancel                  │ cancel (admin)
   ▼                              ▼                         ▼
CANCELLED ◄───────────────────────────────────────────────┘
                                                            READY ──(assigned rider)──► PICKED_UP ──(rider)──► DELIVERED
```

Rules enforced in `src/services/orders.ts`:

- Only the listed transitions are legal; anything else is `409 invalid_transition`.
- `PLACED → ACCEPTED` **requires** `payment_status = paid` (`402` otherwise).
- `READY → PICKED_UP` and `PICKED_UP → DELIVERED` **require an assigned rider**;
  only that rider (or an admin) may perform them.
- Same-status calls are idempotent no-ops.
- Every transition is a conditional `UPDATE ... WHERE id = ? AND status = ?`, so
  concurrent callers cannot both apply a transition.

---

## Dispatch design (walkthrough answers)

### How double assignment is prevented

Offers are created **serially** by the dispatch worker: only one `PENDING` offer
per order exists at a time, because `processJob` refuses to create a new offer
while an active one is open, and the offer-expiry path (`runExpiryTick`)
re-enqueues only after the previous offer is marked `EXPIRED`.

Even if two accepts race, the winner is decided by a **single atomic SQL
statement**:

```sql
UPDATE orders SET rider_id = ?, assigned_at = ?, updated_at = ?
WHERE id = ? AND rider_id IS NULL AND status = 'READY';
```

SQLite serialises writes, so exactly one caller gets `changes = 1`. Everyone
else gets `changes = 0` → `409 already_assigned`, and any other open offers for
the order are cancelled. This is the *only* place `rider_id` is set, so two
riders can never own one order. Capacity is checked in the same critical
section: a rider is a candidate only while `active_orders + open_offers <
capacity`, and accept re-checks `activeOrderCount < capacity`.

### What happens when a rider accepts after the timeout

Each offer has `expires_at = created_at + OFFER_TTL_SECONDS` (default 30s).
`acceptOffer` first checks `offer.expires_at <= now`; if so it marks the offer
`EXPIRED`, re-enqueues dispatch for the next-nearest rider (`409 offer_expired`)
and rejects the accept. The background `runExpiryTick` also proactively expires
offers and re-dispatches, so a silent rider never stalls an order. A late accept
therefore never claims an order that has already moved on.

### How location writes scale

The request path writes to an **in-memory hash-grid** (`src/geo/geoStore.ts`) —
O(1) cell insert, no network hop — which is the Redis-GEO stand-in. A durable
SQLite copy is written in the same call for recovery. Nearest-rider queries use
`nearest(lat, lng, { radiusM, limit, filter })`, walking outward ring by ring,
so dispatch cost grows with the search radius, not the fleet size. Riders silent
for `RIDER_OFFLINE_SECONDS` (60s) are marked `OFFLINE` and removed from the grid,
so they stop receiving work. To scale horizontally, swap the `GeoStore` for
Redis GEO / PostGIS behind the same interface and shard the dispatch queue.

### Other dispatch properties

- **Surge-aware**: when `SURGE_MULTIPLIER > 1`, the search radius expands 1.5×
  and the delivery fee scales, filling demand faster during peaks.
- **Batching (bonus)**: `pickCandidates` prefers a rider whose current drop-off
  is within ~1.5km of the new order's drop-off, so up to `capacity` orders ride
  one route.
- **Auto-retry**: no candidate free right now → the job is re-queued after
  `DISPATCH_RETRY_MS`; jobs give up after `DISPATCH_TTL_SECONDS`.

---

## Realtime tracking (SSE)

`GET /api/orders/:id/track` (customer/restaurant/rider/admin — parties only)
streams `text/event-stream`:

| Event | Payload |
| --- | --- |
| `snapshot` | `{ order, eta }` — sent immediately on connect. |
| `status` | `{ order }` — on every state change. |
| `location` | `{ rider_id, lat, lng, at }` — on each rider ping. |
| `eta` | `{ stage, eta_seconds, distance_m }` — recalculated as the rider moves. |

`eta.stage` is one of `AWAITING_RIDER`, `EN_ROUTE_TO_RESTAURANT`,
`EN_ROUTE_TO_CUSTOMER`, `COMPLETED`. A `: keep-alive` comment is sent every 15s.

```bash
curl -N -H "Authorization: Bearer $CUSTOMER_TOKEN" \
  http://localhost:3000/api/orders/$ORDER_ID/track
```

---

## Payments

The mock provider signs each event: `v1 = HMAC-SHA256(secret, "<t>.<rawBody>")`.
The server verifies against the **raw** body (captured before JSON parsing),
rejects timestamps outside `SIGNATURE_TOLERANCE_SECONDS` (`400`), rejects bad
signatures (`401`), and records the event id so a replayed webhook is a no-op
(`idempotent: true`). Payment success flips the order's `payment_status` to
`paid`, which is what unlocks the `PLACED → ACCEPTED` transition.

---

## AI support

`POST /api/support/ask` answers *"where is my order?"* and *"why is it late?"*
by calling tools over **real order data** (`get_order`, `get_order_events`,
`classify_delay`) and assembling the reply **only** from tool output — the
assistant never invents a status. The response includes the `tools_used` list and
the underlying data so replies are auditable. If `OPENAI_API_KEY` is set, the
grounded draft is optionally rephrased by an LLM; the facts still come from the
tools. `POST /api/support/classify-delay` exposes the delay classifier to ops
(admin/restaurant), returning reasons such as `AWAITING_PAYMENT`,
`SEARCHING_RIDER`, `NO_RIDER_AVAILABLE`, `RIDER_DELAYED` — never a fabricated
label.

---

## Tests, simulator, load

```bash
npm test          # Vitest + supertest: 42 tests across 7 suites
```

Coverage: state machine + idempotency, dispatch concurrency/expiry/batching,
location store + offline detection, realtime ETA, payment signature/replay,
grounded support, and the eval-actor contract.

Simulator (needs a running server with `ENABLE_EVAL=true`):

```bash
npm run dev                       # terminal 1

npm run simulate                  # 100 riders, 200 orders in ~2 min
RIDERS=100 ORDERS=300 npm run simulate

npm run simulate:race             # hammer one offer; prove single winner
```

`npm run simulate` provisions actors, moves riders while placing/paying/readying
orders, lets riders accept and complete deliveries, then prints delivered counts
and a **double-assignment count (must be 0)**.

`npm run simulate:race` fires `HAMMER` concurrent accepts for one offer and
asserts exactly one fresh winner, that impostors are rejected, and that a rider
who accepts after the TTL is rejected and the order is reoffered.

---

## Environment variables

| Var | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port. |
| `DB_PATH` | `./data/tomato.db` | SQLite file (`:memory:` for ephemeral). |
| `DB_DRIVER` | `better-sqlite3` | `better-sqlite3` (native) or `node-sqlite` (built-in, no build). |
| `JWT_SECRET` | dev value | JWT signing key. |
| `ENABLE_EVAL` | `true` | Enables `POST /api/eval/actors`. |
| `DISPATCH_RADIUS_M` | `5000` | Nearest-rider search radius. |
| `OFFER_TTL_SECONDS` | `30` | Accept window before the offer moves on. |
| `DISPATCH_RETRY_MS` | `3000` | Retry delay when no rider is free. |
| `DISPATCH_TTL_SECONDS` | `900` | Give up dispatching after this. |
| `RIDER_OFFLINE_SECONDS` | `60` | Silence before a rider is marked OFFLINE. |
| `RIDER_SPEED_KMH` | `24` | ETA speed assumption. |
| `SURGE_MULTIPLIER` | `1` | `>1` expands radius + raises delivery fee. |
| `PAYMENT_WEBHOOK_SECRET` | `whsec_aiopen_r2_test` | Webhook HMAC secret. |
| `SIGNATURE_TOLERANCE_SECONDS` | `300` | Allowed webhook clock skew. |
| `RATE_LIMIT_GLOBAL_PER_MIN` | `100000` | Global request cap. |
| `RATE_LIMIT_SENSITIVE_PER_MIN` | `120` | Cap on auth/support routes. |
| `GOOGLE_MAPS_API_KEY` | (unset) | Public browser Maps key for the dashboard map. |
| `OPENAI_API_KEY` | (unset) | Optional LLM phrasing for support. |

---

## Design notes

- **Drivers**: `better-sqlite3` is the default (fast, synchronous, WAL). Where a
  native build isn't possible, set `DB_DRIVER=node-sqlite` to use Node's built-in
  `node:sqlite` — the DB layer exposes one `SqlClient` interface for both. The
  test suite uses `node-sqlite` via `tests/env.ts`.
- **Rate limiting**: a fixed-window limiter guards every request globally and
  tighter limits on auth/support.
- **Atomicity**: SQLite's serialized writes make the conditional `UPDATE`s in
  dispatch and the state machine safe without extra locking.
