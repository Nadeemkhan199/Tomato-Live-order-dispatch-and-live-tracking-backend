import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config';
import { AppError } from './errors';
import { logger } from './logger';

export type Role = 'customer' | 'restaurant' | 'rider' | 'admin';

export interface AuthUser {
  id: string;
  role: Role;
  name?: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
      /** Raw request body, captured for HMAC signature verification. */
      rawBody?: Buffer;
    }
  }
}

export function signToken(user: AuthUser): string {
  return jwt.sign({ sub: user.id, role: user.role, name: user.name ?? '' }, config.jwtSecret, {
    expiresIn: '30d',
  });
}

export function verifyToken(token: string): AuthUser {
  try {
    const payload = jwt.verify(token, config.jwtSecret) as jwt.JwtPayload;
    return { id: String(payload.sub), role: payload.role as Role, name: payload.name as string };
  } catch (e) {
    logger.debug('JWT verification failed', e instanceof Error ? e.message : e);
    throw AppError.unauthorized('Invalid or expired token');
  }
}

/** Requires a valid Bearer token. */
export function authenticate(req: Request, _res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return next(AppError.unauthorized());
  }
  try {
    req.user = verifyToken(header.slice('Bearer '.length).trim());
    next();
  } catch (e) {
    next(e);
  }
}

/** Requires the authenticated user to have one of the given roles. */
export function requireRole(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(AppError.unauthorized());
    if (!roles.includes(req.user.role)) {
      return next(AppError.forbidden(`Requires role: ${roles.join(' or ')}`));
    }
    next();
  };
}

/**
 * Allows the action when the caller is an admin, or is the same actor as the
 * `:id` path param. Used for "act on your own resources" rules.
 */
export function requireSelfOrAdmin(paramName = 'id') {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) return next(AppError.unauthorized());
    if (req.user.role === 'admin') return next();
    if (req.user.id !== req.params[paramName]) {
      return next(AppError.forbidden('You may only act on your own resources'));
    }
    next();
  };
}
