import { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { logger } from './logger';

/**
 * A single error shape for the whole API:
 *   { "error": { "code": string, "message": string, "details"?: unknown } }
 */
export class AppError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }

  static badRequest(message = 'Invalid request', details?: unknown) {
    return new AppError(400, 'validation_error', message, details);
  }
  static unauthorized(message = 'Missing or invalid authentication') {
    return new AppError(401, 'unauthorized', message);
  }
  static forbidden(message = 'Forbidden') {
    return new AppError(403, 'forbidden', message);
  }
  static notFound(message = 'Resource not found') {
    return new AppError(404, 'not_found', message);
  }
  static conflict(code: string, message: string, details?: unknown) {
    return new AppError(409, code, message, details);
  }
  static paymentRequired(message = 'Payment required before this action') {
    return new AppError(402, 'payment_required', message);
  }
  static rateLimited(message = 'Rate limit exceeded') {
    return new AppError(429, 'rate_limited', message);
  }
  static internal(message = 'Internal server error') {
    return new AppError(500, 'internal_error', message);
  }
}

export const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => unknown | Promise<unknown>) =>
  (req: Request, res: Response, next: NextFunction) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };

export function notFoundHandler(req: Request, res: Response) {
  res.status(404).json({
    error: { code: 'not_found', message: `Route not found: ${req.method} ${req.path}` },
  });
}

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof ZodError) {
    return res.status(400).json({
      error: {
        code: 'validation_error',
        message: 'Invalid request',
        details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      },
    });
  }
  if (err instanceof AppError) {
    if (err.status >= 500) logger.error(err.message, err.details);
    return res.status(err.status).json({
      error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) },
    });
  }
  logger.error('Unhandled error', err);
  const message = err instanceof Error ? err.message : 'Internal server error';
  return res.status(500).json({ error: { code: 'internal_error', message } });
}
