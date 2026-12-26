"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const zod_1 = require("zod");
const config_1 = require("../config");
const auth_1 = require("../core/auth");
const errors_1 = require("../core/errors");
const ids_1 = require("../core/ids");
const validate_1 = require("../core/validate");
const db_1 = require("../db");
const riders_1 = require("../services/riders");
const users_1 = require("../services/users");
const router = (0, express_1.Router)();
const actorsSchema = zod_1.z.object({
    riders: zod_1.z.number().int().min(0).max(2000),
    restaurants: zod_1.z.number().int().min(0).max(2000),
    customers: zod_1.z.number().int().min(0).max(20000),
    near: zod_1.z.object({
        lat: zod_1.z.number().min(-90).max(90),
        lng: zod_1.z.number().min(-180).max(180),
    }),
    rider_capacity: zod_1.z.number().int().min(1).max(10).default(2),
});
/**
 * Test hook: provision riders / restaurants / customers with signed tokens.
 * Enabled via the ENABLE_EVAL env flag on the deployment.
 */
router.post('/actors', (0, validate_1.validateBody)(actorsSchema), (0, errors_1.asyncHandler)((req, res) => {
    if (!config_1.config.enableEval)
        throw errors_1.AppError.forbidden('Eval hooks are disabled (set ENABLE_EVAL=true)');
    const { riders, restaurants, customers, near, rider_capacity } = req.body;
    const jitter = () => (Math.random() - 0.5) * 0.03; // scatter within ~1.5km
    const riderOut = [];
    for (let i = 0; i < riders; i++) {
        const id = (0, ids_1.newId)('ridr');
        (0, users_1.createUser)({ id, role: 'rider', name: `rider-${i}` });
        (0, riders_1.ensureRider)(id, rider_capacity);
        // Make the rider immediately online + available at the given location.
        const lat = near.lat + jitter();
        const lng = near.lng + jitter();
        (0, riders_1.ingestLocation)(id, { lat, lng });
        riderOut.push({ id, token: (0, auth_1.signToken)({ id, role: 'rider' }), capacity: rider_capacity, lat, lng });
    }
    const restaurantOut = [];
    for (let i = 0; i < restaurants; i++) {
        const id = (0, ids_1.newId)('rest');
        (0, users_1.createUser)({ id, role: 'restaurant', name: `restaurant-${i}` });
        const lat = near.lat + jitter();
        const lng = near.lng + jitter();
        db_1.db.prepare('INSERT INTO restaurants (id, name, lat, lng, created_at) VALUES (?, ?, ?, ?, ?)').run(id, `restaurant-${i}`, lat, lng, (0, ids_1.now)());
        restaurantOut.push({ id, token: (0, auth_1.signToken)({ id, role: 'restaurant' }), lat, lng });
    }
    const customerOut = [];
    for (let i = 0; i < customers; i++) {
        const id = (0, ids_1.newId)('cust');
        (0, users_1.createUser)({ id, role: 'customer', name: `customer-${i}` });
        customerOut.push({ id, token: (0, auth_1.signToken)({ id, role: 'customer' }) });
    }
    res.status(200).json({ riders: riderOut, restaurants: restaurantOut, customers: customerOut });
}));
exports.default = router;
//# sourceMappingURL=eval.js.map