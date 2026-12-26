import { Router } from 'express';
import { z } from 'zod';
import { authenticate, Role, signToken } from '../core/auth';
import { AppError, asyncHandler } from '../core/errors';
import { validateBody } from '../core/validate';
import { db } from '../db';
import { getUserByEmail } from '../services/repos';
import { createUser, serializeUser, verifyPassword } from '../services/users';

const router = Router();

const registerSchema = z.object({
  role: z.enum(['customer', 'restaurant', 'rider', 'admin']),
  name: z.string().min(1).max(80).optional(),
  email: z.string().email(),
  password: z.string().min(6).max(128),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

router.post(
  '/register',
  validateBody(registerSchema),
  asyncHandler((req, res) => {
    const { role, name, email, password } = req.body as z.infer<typeof registerSchema>;

    // Admin accounts may only be bootstrapped while none exist yet.
    if (role === 'admin') {
      const admins = db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin'`).get() as { n: number };
      if (admins.n > 0) throw AppError.forbidden('Admin registration is closed');
    }

    const user = createUser({ role, name, email, password });
    const token = signToken({ id: user.id, role: user.role as Role, name: user.name ?? undefined });
    res.status(201).json({ token, user: serializeUser(user) });
  }),
);

router.post(
  '/login',
  validateBody(loginSchema),
  asyncHandler((req, res) => {
    const { email, password } = req.body as z.infer<typeof loginSchema>;
    const user = getUserByEmail(email);
    if (!user || !verifyPassword(password, user.password_hash)) {
      throw AppError.unauthorized('Invalid email or password');
    }
    const token = signToken({ id: user.id, role: user.role as Role, name: user.name ?? undefined });
    res.json({ token, user: serializeUser(user) });
  }),
);

router.get(
  '/me',
  authenticate,
  asyncHandler((req, res) => {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id);
    if (!user) throw AppError.notFound('User not found');
    res.json({ user: serializeUser(user as never), auth: req.user });
  }),
);

export default router;
