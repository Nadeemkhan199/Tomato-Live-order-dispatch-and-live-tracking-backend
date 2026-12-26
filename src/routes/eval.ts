import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config';
import { Role, signToken } from '../core/auth';
import { AppError, asyncHandler } from '../core/errors';
import { newId, now } from '../core/ids';
import { validateBody } from '../core/validate';
import { db } from '../db';
import { ensureRider, ingestLocation } from '../services/riders';
import { createUser } from '../services/users';

const router = Router();

const actorsSchema = z.object({
  riders: z.number().int().min(0).max(2000),
  restaurants: z.number().int().min(0).max(2000),
  customers: z.number().int().min(0).max(20000),
  near: z.object({
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
  }),
  rider_capacity: z.number().int().min(1).max(10).default(2),
});

/**
 * Test hook: provision riders / restaurants / customers with signed tokens.
 * Enabled via the ENABLE_EVAL env flag on the deployment.
 */
router.post(
  '/actors',
  validateBody(actorsSchema),
  asyncHandler((req, res) => {
    if (!config.enableEval) throw AppError.forbidden('Eval hooks are disabled (set ENABLE_EVAL=true)');

    const { riders, restaurants, customers, near, rider_capacity } = req.body as z.infer<typeof actorsSchema>;
    const jitter = () => (Math.random() - 0.5) * 0.03; // scatter within ~1.5km

    const riderOut: Array<{ id: string; token: string; capacity: number; lat: number; lng: number }> = [];
    for (let i = 0; i < riders; i++) {
      const id = newId('ridr');
      createUser({ id, role: 'rider' as Role, name: `rider-${i}` });
      ensureRider(id, rider_capacity);
      // Make the rider immediately online + available at the given location.
      const lat = near.lat + jitter();
      const lng = near.lng + jitter();
      ingestLocation(id, { lat, lng });
      riderOut.push({ id, token: signToken({ id, role: 'rider' }), capacity: rider_capacity, lat, lng });
    }

    const restaurantOut: Array<{ id: string; token: string; lat: number; lng: number }> = [];
    for (let i = 0; i < restaurants; i++) {
      const id = newId('rest');
      createUser({ id, role: 'restaurant' as Role, name: `restaurant-${i}` });
      const lat = near.lat + jitter();
      const lng = near.lng + jitter();
      db.prepare('INSERT INTO restaurants (id, name, lat, lng, created_at) VALUES (?, ?, ?, ?, ?)').run(
        id,
        `restaurant-${i}`,
        lat,
        lng,
        now(),
      );
      restaurantOut.push({ id, token: signToken({ id, role: 'restaurant' }), lat, lng });
    }

    const customerOut: Array<{ id: string; token: string }> = [];
    for (let i = 0; i < customers; i++) {
      const id = newId('cust');
      createUser({ id, role: 'customer' as Role, name: `customer-${i}` });
      customerOut.push({ id, token: signToken({ id, role: 'customer' }) });
    }

    res.status(200).json({ riders: riderOut, restaurants: restaurantOut, customers: customerOut });
  }),
);

export default router;
