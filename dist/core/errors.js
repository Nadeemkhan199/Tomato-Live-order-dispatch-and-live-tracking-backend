"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.asyncHandler = exports.AppError = void 0;
exports.notFoundHandler = notFoundHandler;
exports.errorHandler = errorHandler;
const zod_1 = require("zod");
const logger_1 = require("./logger");
/**
 * A single error shape for the whole API:
 *   { "error": { "code": string, "message": string, "details"?: unknown } }
 */
class AppError extends Error {
    constructor(status, code, message, details) {
        super(message);
        this.status = status;
        this.code = code;
        this.details = details;
    }
    static badRequest(message = 'Invalid request', details) {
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
    static conflict(code, message, details) {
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
exports.AppError = AppError;
const asyncHandler = (fn) => (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
};
exports.asyncHandler = asyncHandler;
function notFoundHandler(req, res) {
    res.status(404).json({
        error: { code: 'not_found', message: `Route not found: ${req.method} ${req.path}` },
    });
}
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function errorHandler(err, _req, res, _next) {
    if (err instanceof zod_1.ZodError) {
        return res.status(400).json({
            error: {
                code: 'validation_error',
                message: 'Invalid request',
                details: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
            },
        });
    }
    if (err instanceof AppError) {
        if (err.status >= 500)
            logger_1.logger.error(err.message, err.details);
        return res.status(err.status).json({
            error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) },
        });
    }
    logger_1.logger.error('Unhandled error', err);
    const message = err instanceof Error ? err.message : 'Internal server error';
    return res.status(500).json({ error: { code: 'internal_error', message } });
}
//# sourceMappingURL=errors.js.map