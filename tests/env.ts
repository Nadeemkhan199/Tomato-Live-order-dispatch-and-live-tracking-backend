// Set environment BEFORE any src module (and therefore config) is imported.
process.env.NODE_ENV = 'test';
process.env.DB_PATH = ':memory:';
// Use the built-in node:sqlite driver so tests need no native build.
process.env.DB_DRIVER = 'node-sqlite';
process.env.LOG_LEVEL = 'error';
process.env.JWT_SECRET = 'test-secret';
process.env.PAYMENT_WEBHOOK_SECRET = 'whsec_aiopen_r2_test';
process.env.ENABLE_EVAL = 'true';
process.env.OFFER_TTL_SECONDS = '30';
process.env.DISPATCH_RETRY_MS = '50';
process.env.DISPATCH_TTL_SECONDS = '900';
process.env.RIDER_OFFLINE_SECONDS = '60';
process.env.RATE_LIMIT_GLOBAL_PER_MIN = '100000';
process.env.RATE_LIMIT_SENSITIVE_PER_MIN = '100000';
