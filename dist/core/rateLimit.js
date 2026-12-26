"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.rateLimit = rateLimit;
const errors_1 = require("./errors");
/**
 * Minimal in-memory fixed-window rate limiter. Keyed by client IP (falls back to
 * a static key). Windows are per-minute. A limit of 0 disables the limiter.
 */
function rateLimit(perMinute, name = 'global') {
    const buckets = new Map();
    return (req, res, next) => {
        if (perMinute <= 0)
            return next();
        const key = `${name}:${clientKey(req)}`;
        const current = Date.now();
        let bucket = buckets.get(key);
        if (!bucket || bucket.resetAt <= current) {
            bucket = { count: 0, resetAt: current + 60_000 };
            buckets.set(key, bucket);
        }
        bucket.count += 1;
        const remaining = Math.max(0, perMinute - bucket.count);
        res.setHeader('X-RateLimit-Limit', String(perMinute));
        res.setHeader('X-RateLimit-Remaining', String(remaining));
        res.setHeader('X-RateLimit-Reset', String(Math.ceil(bucket.resetAt / 1000)));
        if (bucket.count > perMinute) {
            res.setHeader('Retry-After', String(Math.ceil((bucket.resetAt - current) / 1000)));
            return next(errors_1.AppError.rateLimited());
        }
        // Opportunistic cleanup to avoid unbounded growth.
        if (buckets.size > 10_000) {
            for (const [k, b] of buckets)
                if (b.resetAt <= current)
                    buckets.delete(k);
        }
        next();
    };
}
function clientKey(req) {
    const auth = req.headers.authorization;
    if (auth)
        return auth.slice(-24);
    const fwd = req.headers['x-forwarded-for'];
    if (typeof fwd === 'string' && fwd.length > 0)
        return fwd.split(',')[0].trim();
    return req.ip || 'unknown';
}
//# sourceMappingURL=rateLimit.js.map