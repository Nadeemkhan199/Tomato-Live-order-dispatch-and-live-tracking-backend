"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.config = void 0;
const dotenv_1 = __importDefault(require("dotenv"));
dotenv_1.default.config();
function num(name, def) {
    const v = process.env[name];
    if (v === undefined || v === '')
        return def;
    const n = Number(v);
    return Number.isFinite(n) ? n : def;
}
function bool(name, def) {
    const v = process.env[name];
    if (v === undefined || v === '')
        return def;
    return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}
function str(name, def) {
    const v = process.env[name];
    return v === undefined || v === '' ? def : v;
}
exports.config = {
    env: str('NODE_ENV', 'development'),
    isTest: process.env.NODE_ENV === 'test',
    port: num('PORT', 3000),
    dbPath: str('DB_PATH', './data/tomato.db'),
    // 'better-sqlite3' (default) or 'node-sqlite' (the built-in node:sqlite driver,
    // useful where a native build is unavailable).
    dbDriver: str('DB_DRIVER', 'better-sqlite3'),
    logLevel: str('LOG_LEVEL', 'info'),
    jwtSecret: str('JWT_SECRET', 'dev-secret-change-me'),
    dispatchRadiusM: num('DISPATCH_RADIUS_M', 5000),
    offerTtlSeconds: num('OFFER_TTL_SECONDS', 30),
    dispatchRetryMs: num('DISPATCH_RETRY_MS', 3000),
    dispatchTtlSeconds: num('DISPATCH_TTL_SECONDS', 900),
    riderOfflineSeconds: num('RIDER_OFFLINE_SECONDS', 60),
    riderSpeedKmh: num('RIDER_SPEED_KMH', 24),
    surgeMultiplier: num('SURGE_MULTIPLIER', 1),
    paymentWebhookSecret: str('PAYMENT_WEBHOOK_SECRET', 'whsec_aiopen_r2_test'),
    signatureToleranceSeconds: num('SIGNATURE_TOLERANCE_SECONDS', 300),
    enableEval: bool('ENABLE_EVAL', true),
    rateLimitGlobalPerMin: num('RATE_LIMIT_GLOBAL_PER_MIN', 100000),
    rateLimitSensitivePerMin: num('RATE_LIMIT_SENSITIVE_PER_MIN', 120),
    openaiApiKey: str('OPENAI_API_KEY', ''),
    openaiBaseUrl: str('OPENAI_BASE_URL', 'https://api.openai.com/v1'),
    openaiModel: str('OPENAI_MODEL', 'gpt-4o-mini'),
    // Public browser key for the ops dashboard's Google Maps view. Restrict it by
    // HTTP referrer in Google Cloud; the dashboard falls back to a canvas map when
    // this is unset.
    googleMapsApiKey: str('GOOGLE_MAPS_API_KEY', ''),
};
//# sourceMappingURL=config.js.map