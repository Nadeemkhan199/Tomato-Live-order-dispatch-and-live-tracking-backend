"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const zod_1 = require("zod");
const auth_1 = require("../core/auth");
const errors_1 = require("../core/errors");
const validate_1 = require("../core/validate");
const db_1 = require("../db");
const repos_1 = require("../services/repos");
const users_1 = require("../services/users");
const router = (0, express_1.Router)();
const registerSchema = zod_1.z.object({
    role: zod_1.z.enum(['customer', 'restaurant', 'rider', 'admin']),
    name: zod_1.z.string().min(1).max(80).optional(),
    email: zod_1.z.string().email(),
    password: zod_1.z.string().min(6).max(128),
});
const loginSchema = zod_1.z.object({
    email: zod_1.z.string().email(),
    password: zod_1.z.string().min(1),
});
router.post('/register', (0, validate_1.validateBody)(registerSchema), (0, errors_1.asyncHandler)((req, res) => {
    const { role, name, email, password } = req.body;
    // Admin accounts may only be bootstrapped while none exist yet.
    if (role === 'admin') {
        const admins = db_1.db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin'`).get();
        if (admins.n > 0)
            throw errors_1.AppError.forbidden('Admin registration is closed');
    }
    const user = (0, users_1.createUser)({ role, name, email, password });
    const token = (0, auth_1.signToken)({ id: user.id, role: user.role, name: user.name ?? undefined });
    res.status(201).json({ token, user: (0, users_1.serializeUser)(user) });
}));
router.post('/login', (0, validate_1.validateBody)(loginSchema), (0, errors_1.asyncHandler)((req, res) => {
    const { email, password } = req.body;
    const user = (0, repos_1.getUserByEmail)(email);
    if (!user || !(0, users_1.verifyPassword)(password, user.password_hash)) {
        throw errors_1.AppError.unauthorized('Invalid email or password');
    }
    const token = (0, auth_1.signToken)({ id: user.id, role: user.role, name: user.name ?? undefined });
    res.json({ token, user: (0, users_1.serializeUser)(user) });
}));
router.get('/me', auth_1.authenticate, (0, errors_1.asyncHandler)((req, res) => {
    const user = db_1.db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    if (!user)
        throw errors_1.AppError.notFound('User not found');
    res.json({ user: (0, users_1.serializeUser)(user), auth: req.user });
}));
exports.default = router;
//# sourceMappingURL=auth.js.map