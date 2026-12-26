"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const zod_1 = require("zod");
const auth_1 = require("../core/auth");
const errors_1 = require("../core/errors");
const validate_1 = require("../core/validate");
const eta_1 = require("../realtime/eta");
const hub_1 = require("../realtime/hub");
const idempotency_1 = require("../services/idempotency");
const orders_1 = require("../services/orders");
const repos_1 = require("../services/repos");
const router = (0, express_1.Router)();
const ORDER_STATUSES = ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'];
const createSchema = zod_1.z.object({
    restaurant_id: zod_1.z.string().min(1),
    items: zod_1.z
        .array(zod_1.z.object({
        name: zod_1.z.string().min(1).max(120),
        qty: zod_1.z.number().int().positive().max(100),
        price_cents: zod_1.z.number().int().nonnegative(),
    }))
        .min(1),
    delivery: zod_1.z.object({
        lat: zod_1.z.number().min(-90).max(90),
        lng: zod_1.z.number().min(-180).max(180),
    }),
    delivery_fee_cents: zod_1.z.number().int().nonnegative().optional(),
});
const statusSchema = zod_1.z.object({
    status: zod_1.z.enum(ORDER_STATUSES),
    reason: zod_1.z.string().max(200).optional(),
});
function assertCanView(order, actor) {
    if (actor.role === 'admin')
        return;
    if (actor.role === 'customer' && order.customer_id === actor.id)
        return;
    if (actor.role === 'restaurant' && order.restaurant_id === actor.id)
        return;
    if (actor.role === 'rider' && order.rider_id === actor.id)
        return;
    throw errors_1.AppError.forbidden('You are not a party to this order');
}
function assertCanActOn(order, actor) {
    if (actor.role === 'admin')
        return;
    if (actor.role === 'customer' && order.customer_id === actor.id)
        return;
    if (actor.role === 'restaurant' && order.restaurant_id === actor.id)
        return;
    if (actor.role === 'rider' && order.rider_id === actor.id)
        return;
    throw errors_1.AppError.forbidden('You are not a party to this order');
}
/**
 * Create an order. Requires the Idempotency-Key header: replaying the same key
 * with the same body returns the original order instead of creating a duplicate.
 */
router.post('/', auth_1.authenticate, (0, auth_1.requireRole)('customer', 'admin'), (0, validate_1.validateBody)(createSchema), (0, errors_1.asyncHandler)((req, res) => {
    const key = req.header('Idempotency-Key');
    if (!key)
        throw errors_1.AppError.badRequest('Idempotency-Key header is required');
    const endpoint = 'POST /api/orders';
    const hash = (0, idempotency_1.requestHash)(req.body);
    const cached = (0, idempotency_1.lookupIdempotency)(key, endpoint, hash);
    if (cached) {
        res.setHeader('Idempotency-Replayed', 'true');
        return res.status(cached.status_code).json(cached.body);
    }
    const input = req.body;
    const restaurant = (0, repos_1.getRestaurantRow)(input.restaurant_id);
    if (!restaurant)
        throw errors_1.AppError.notFound(`Restaurant ${input.restaurant_id} not found`);
    const order = (0, orders_1.createOrder)(req.user.id, input);
    const body = (0, orders_1.serializeOrder)(order);
    (0, idempotency_1.saveIdempotency)(key, endpoint, hash, 201, body);
    return res.status(201).json(body);
}));
/** Advance the order through its state machine. */
router.post('/:id/status', auth_1.authenticate, (0, validate_1.validateBody)(statusSchema), (0, errors_1.asyncHandler)((req, res) => {
    const { status, reason } = req.body;
    const order = (0, orders_1.getOrderOrThrow)(req.params.id);
    assertCanActOn(order, req.user);
    const { order: updated } = (0, orders_1.updateStatus)(order.id, status, req.user, reason);
    res.json((0, orders_1.serializeOrder)(updated));
}));
/** Full order snapshot. */
router.get('/:id', auth_1.authenticate, (0, errors_1.asyncHandler)((req, res) => {
    const order = (0, orders_1.getOrderOrThrow)(req.params.id);
    assertCanView(order, req.user);
    res.json((0, orders_1.serializeOrder)(order));
}));
/** Audit trail of the order's events. */
router.get('/:id/events', auth_1.authenticate, (0, errors_1.asyncHandler)((req, res) => {
    const order = (0, orders_1.getOrderOrThrow)(req.params.id);
    assertCanView(order, req.user);
    res.json({ events: (0, orders_1.getOrderEvents)(order.id) });
}));
/**
 * Live tracking over Server-Sent Events. Emits an initial `snapshot`, then
 * `status`, `location` and `eta` frames as the order progresses.
 */
router.get('/:id/track', auth_1.authenticate, (0, errors_1.asyncHandler)((req, res) => {
    const order = (0, orders_1.getOrderOrThrow)(req.params.id);
    assertCanView(order, req.user);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    const send = (event, data) => {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    send('snapshot', { order: (0, orders_1.serializeOrder)(order), eta: (0, eta_1.computeEta)(order) });
    const unsubscribe = hub_1.hub.subscribe(order.id, res);
    const heartbeat = setInterval(() => {
        try {
            res.write(': keep-alive\n\n');
        }
        catch {
            /* ignore */
        }
    }, 15_000);
    req.on('close', () => {
        clearInterval(heartbeat);
        unsubscribe();
        res.end();
    });
}));
exports.default = router;
//# sourceMappingURL=orders.js.map