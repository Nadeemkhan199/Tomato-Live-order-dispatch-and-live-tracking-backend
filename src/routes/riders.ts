import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireRole, requireSelfOrAdmin } from '../core/auth';
import { asyncHandler } from '../core/errors';
import { validateBody } from '../core/validate';
import { db } from '../db';
import { acceptOffer, declineOffer } from '../services/dispatch';
import { serializeOrder } from '../services/orders';
import { listOffersForRider } from '../services/repos';
import { ingestLocation } from '../services/riders';

const router = Router();

const locationSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

/**
 * Rider location ping (expected every ~5s). Writes to the in-memory geo index
 * and a durable SQLite copy, revives OFFLINE riders, and fans ETA updates out
 * to tracking subscribers.
 */
router.post(
  '/:id/location',
  authenticate,
  requireRole('rider', 'admin'),
  requireSelfOrAdmin('id'),
  validateBody(locationSchema),
  asyncHandler((req, res) => {
    const result = ingestLocation(req.params.id, req.body as z.infer<typeof locationSchema>);
    res.json(result);
  }),
);

/** Open offers for this rider. `?all=1` returns every offer, not just pending. */
router.get(
  '/:id/offers',
  authenticate,
  requireRole('rider', 'admin'),
  requireSelfOrAdmin('id'),
  asyncHandler((req, res) => {
    const includeAll = req.query.all === '1' || req.query.all === 'true';
    const rows = includeAll
      ? (db.prepare('SELECT * FROM offers WHERE rider_id = ? ORDER BY created_at DESC').all(req.params.id) as Array<{
          id: string;
          order_id: string;
          status: string;
          distance_m: number | null;
          expires_at: number;
          created_at: number;
        }>)
      : listOffersForRider(req.params.id, 'PENDING');

    const offers = rows.map((o) => ({
      offer_id: o.id,
      order_id: o.order_id,
      status: o.status,
      distance_m: o.distance_m,
      expires_at: new Date(o.expires_at).toISOString(),
      created_at: new Date(o.created_at).toISOString(),
    }));
    res.json({ offers });
  }),
);

/** Accept an open offer. Idempotent; atomically claims the order. */
router.post(
  '/:id/offers/:offerId/accept',
  authenticate,
  requireRole('rider', 'admin'),
  requireSelfOrAdmin('id'),
  asyncHandler((req, res) => {
    const { order, offer, idempotent } = acceptOffer(req.params.id, req.params.offerId);
    res.json({
      offer_id: offer.id,
      order_id: order.id,
      status: order.status,
      assigned: true,
      idempotent,
      order: serializeOrder(order),
    });
  }),
);

/** Decline an open offer so dispatch can try the next rider immediately. */
router.post(
  '/:id/offers/:offerId/decline',
  authenticate,
  requireRole('rider', 'admin'),
  requireSelfOrAdmin('id'),
  asyncHandler((req, res) => {
    const result = declineOffer(req.params.id, req.params.offerId);
    res.json(result);
  }),
);

export default router;
