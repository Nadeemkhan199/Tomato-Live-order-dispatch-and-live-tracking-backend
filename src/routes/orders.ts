import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../core/auth';
import { AppError, asyncHandler } from '../core/errors';
import { validateBody } from '../core/validate';
import { OrderStatus } from '../db';
import { computeEta } from '../realtime/eta';
import { hub } from '../realtime/hub';
import { lookupIdempotency, requestHash, saveIdempotency } from '../services/idempotency';
import {
  createOrder,
  getOrderEvents,
  getOrderOrThrow,
  serializeOrder,
  updateStatus,
} from '../services/orders';
import { getRestaurantRow } from '../services/repos';

const router = Router();

const ORDER_STATUSES = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'] as const;

const createSchema = z.object({
  restaurant_id: z.string().min(1),
  items: z
    .array(
      z.object({
        name: z.string().min(1).max(120),
        qty: z.number().int().positive().max(100),
        price_cents: z.number().int().nonnegative(),
      }),
    )
    .min(1),
  delivery: z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  }),
  delivery_fee_cents: z.number().int().nonnegative().optional(),
});

const statusSchema = z.object({
  status: z.enum(ORDER_STATUSES),
  reason: z.string().max(200).optional(),
});

type Actor = { id: string; role: string };

function assertCanView(order: { customer_id: string; restaurant_id: string; rider_id: string | null }, actor: Actor) {
  if (actor.role === 'admin') return;
  if (actor.role === 'customer' && order.customer_id === actor.id) return;
  if (actor.role === 'restaurant' && order.restaurant_id === actor.id) return;
  if (actor.role === 'rider' && order.rider_id === actor.id) return;
  throw AppError.forbidden('You are not a party to this order');
}

function assertCanActOn(order: { customer_id: string; restaurant_id: string; rider_id: string | null }, actor: Actor) {
  if (actor.role === 'admin') return;
  if (actor.role === 'customer' && order.customer_id === actor.id) return;
  if (actor.role === 'restaurant' && order.restaurant_id === actor.id) return;
  if (actor.role === 'rider' && order.rider_id === actor.id) return;
  throw AppError.forbidden('You are not a party to this order');
}

/**
 * Create an order. Requires the Idempotency-Key header: replaying the same key
 * with the same body returns the original order instead of creating a duplicate.
 */
router.post(
  '/',
  authenticate,
  requireRole('customer', 'admin'),
  validateBody(createSchema),
  asyncHandler((req, res) => {
    const key = req.header('Idempotency-Key');
    if (!key) throw AppError.badRequest('Idempotency-Key header is required');

    const endpoint = 'POST /api/orders';
    const hash = requestHash(req.body);
    const cached = lookupIdempotency(key, endpoint, hash);
    if (cached) {
      res.setHeader('Idempotency-Replayed', 'true');
      return res.status(cached.status_code).json(cached.body);
    }

    const input = req.body as z.infer<typeof createSchema>;
    const restaurant = getRestaurantRow(input.restaurant_id);
    if (!restaurant) throw AppError.notFound(`Restaurant ${input.restaurant_id} not found`);

    const order = createOrder(req.user!.id, input);
    const body = serializeOrder(order);
    saveIdempotency(key, endpoint, hash, 201, body);
    return res.status(201).json(body);
  }),
);

/** Advance the order through its state machine. */
router.post(
  '/:id/status',
  authenticate,
  validateBody(statusSchema),
  asyncHandler((req, res) => {
    const { status, reason } = req.body as z.infer<typeof statusSchema>;
    const order = getOrderOrThrow(req.params.id);
    assertCanActOn(order, req.user!);
    const { order: updated } = updateStatus(order.id, status as OrderStatus, req.user!, reason);
    res.json(serializeOrder(updated));
  }),
);

/** Full order snapshot. */
router.get(
  '/:id',
  authenticate,
  asyncHandler((req, res) => {
    const order = getOrderOrThrow(req.params.id);
    assertCanView(order, req.user!);
    res.json(serializeOrder(order));
  }),
);

/** Audit trail of the order's events. */
router.get(
  '/:id/events',
  authenticate,
  asyncHandler((req, res) => {
    const order = getOrderOrThrow(req.params.id);
    assertCanView(order, req.user!);
    res.json({ events: getOrderEvents(order.id) });
  }),
);

/**
 * Live tracking over Server-Sent Events. Emits an initial `snapshot`, then
 * `status`, `location` and `eta` frames as the order progresses.
 */
router.get(
  '/:id/track',
  authenticate,
  asyncHandler((req, res) => {
    const order = getOrderOrThrow(req.params.id);
    assertCanView(order, req.user!);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const send = (event: string, data: unknown) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    send('snapshot', { order: serializeOrder(order), eta: computeEta(order) });

    const unsubscribe = hub.subscribe(order.id, res);
    const heartbeat = setInterval(() => {
      try {
        res.write(': keep-alive\n\n');
      } catch {
        /* ignore */
      }
    }, 15_000);

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
      res.end();
    });
  }),
);

export default router;
