"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const zod_1 = require("zod");
const auth_1 = require("../core/auth");
const errors_1 = require("../core/errors");
const validate_1 = require("../core/validate");
const db_1 = require("../db");
const dispatch_1 = require("../services/dispatch");
const orders_1 = require("../services/orders");
const repos_1 = require("../services/repos");
const riders_1 = require("../services/riders");
const router = (0, express_1.Router)();
const locationSchema = zod_1.z.object({
    lat: zod_1.z.number().min(-90).max(90),
    lng: zod_1.z.number().min(-180).max(180),
});
/**
 * Rider location ping (expected every ~5s). Writes to the in-memory geo index
 * and a durable SQLite copy, revives OFFLINE riders, and fans ETA updates out
 * to tracking subscribers.
 */
router.post('/:id/location', auth_1.authenticate, (0, auth_1.requireRole)('rider', 'admin'), (0, auth_1.requireSelfOrAdmin)('id'), (0, validate_1.validateBody)(locationSchema), (0, errors_1.asyncHandler)((req, res) => {
    const result = (0, riders_1.ingestLocation)(req.params.id, req.body);
    res.json(result);
}));
/** Open offers for this rider. `?all=1` returns every offer, not just pending. */
router.get('/:id/offers', auth_1.authenticate, (0, auth_1.requireRole)('rider', 'admin'), (0, auth_1.requireSelfOrAdmin)('id'), (0, errors_1.asyncHandler)((req, res) => {
    const includeAll = req.query.all === '1' || req.query.all === 'true';
    const rows = includeAll
        ? db_1.db.prepare('SELECT * FROM offers WHERE rider_id = ? ORDER BY created_at DESC').all(req.params.id)
        : (0, repos_1.listOffersForRider)(req.params.id, 'PENDING');
    const offers = rows.map((o) => ({
        offer_id: o.id,
        order_id: o.order_id,
        status: o.status,
        distance_m: o.distance_m,
        expires_at: new Date(o.expires_at).toISOString(),
        created_at: new Date(o.created_at).toISOString(),
    }));
    res.json({ offers });
}));
/** Accept an open offer. Idempotent; atomically claims the order. */
router.post('/:id/offers/:offerId/accept', auth_1.authenticate, (0, auth_1.requireRole)('rider', 'admin'), (0, auth_1.requireSelfOrAdmin)('id'), (0, errors_1.asyncHandler)((req, res) => {
    const { order, offer, idempotent } = (0, dispatch_1.acceptOffer)(req.params.id, req.params.offerId);
    res.json({
        offer_id: offer.id,
        order_id: order.id,
        status: order.status,
        assigned: true,
        idempotent,
        order: (0, orders_1.serializeOrder)(order),
    });
}));
/** Decline an open offer so dispatch can try the next rider immediately. */
router.post('/:id/offers/:offerId/decline', auth_1.authenticate, (0, auth_1.requireRole)('rider', 'admin'), (0, auth_1.requireSelfOrAdmin)('id'), (0, errors_1.asyncHandler)((req, res) => {
    const result = (0, dispatch_1.declineOffer)(req.params.id, req.params.offerId);
    res.json(result);
}));
exports.default = router;
//# sourceMappingURL=riders.js.map