"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.verifySignature = verifySignature;
exports.handleWebhook = handleWebhook;
const crypto_1 = __importDefault(require("crypto"));
const config_1 = require("../config");
const db_1 = require("../db");
const errors_1 = require("../core/errors");
const ids_1 = require("../core/ids");
const orders_1 = require("./orders");
const repos_1 = require("./repos");
/**
 * Verifies the `X-Signature: t=<unix>,v1=<hex>` header with
 * HMAC-SHA256(secret, `${t}.${rawBody}`). Also enforces a timestamp tolerance so
 * stale/replayed signatures are rejected.
 */
function verifySignature(rawBody, header) {
    if (!header)
        return { valid: false, reason: 'missing_signature' };
    const parts = {};
    for (const piece of header.split(',')) {
        const idx = piece.indexOf('=');
        if (idx > 0)
            parts[piece.slice(0, idx).trim()] = piece.slice(idx + 1).trim();
    }
    const t = parts.t;
    const v1 = parts.v1;
    if (!t || !v1)
        return { valid: false, reason: 'malformed_signature' };
    if (!/^[0-9a-f]+$/i.test(v1))
        return { valid: false, reason: 'malformed_signature' };
    const expected = crypto_1.default
        .createHmac('sha256', config_1.config.paymentWebhookSecret)
        .update(`${t}.${rawBody.toString('utf8')}`)
        .digest('hex');
    const expectedBuf = Buffer.from(expected, 'hex');
    const providedBuf = Buffer.from(v1, 'hex');
    if (expectedBuf.length !== providedBuf.length || !crypto_1.default.timingSafeEqual(expectedBuf, providedBuf)) {
        return { valid: false, reason: 'signature_mismatch' };
    }
    const ts = Number(t);
    if (!Number.isFinite(ts))
        return { valid: false, reason: 'bad_timestamp' };
    const skew = Math.abs((0, ids_1.toEpochSeconds)((0, ids_1.now)()) - ts);
    if (skew > config_1.config.signatureToleranceSeconds)
        return { valid: false, reason: 'timestamp_out_of_tolerance' };
    return { valid: true, ts };
}
/**
 * Handle a (already signature-verified) webhook. Idempotent on the event id so
 * replayed events never double-apply.
 */
function handleWebhook(rawBody, signatureHeader) {
    const check = verifySignature(rawBody, signatureHeader);
    if (!check.valid) {
        if (check.reason === 'timestamp_out_of_tolerance' || check.reason === 'bad_timestamp') {
            throw errors_1.AppError.badRequest(`Webhook rejected: ${check.reason}`);
        }
        throw errors_1.AppError.unauthorized(`Webhook rejected: ${check.reason}`);
    }
    let event;
    try {
        event = JSON.parse(rawBody.toString('utf8'));
    }
    catch {
        throw errors_1.AppError.badRequest('Invalid JSON body');
    }
    if (!event || typeof event.id !== 'string' || event.id.length === 0) {
        throw errors_1.AppError.badRequest('Missing event id');
    }
    const ts = (0, ids_1.now)();
    const existing = db_1.db.prepare('SELECT id FROM webhook_events WHERE id = ?').get(event.id);
    if (existing) {
        return { received: true, idempotent: true, event_id: event.id };
    }
    // Reserve the event id first, roll back if processing fails, so a crashed
    // handler can still be retried.
    db_1.db.prepare('INSERT INTO webhook_events (id, type, received_at) VALUES (?, ?, ?)').run(event.id, event.type ?? null, ts);
    try {
        if (event.type === 'payment.succeeded') {
            const orderId = event.data?.order_id;
            if (!orderId)
                throw errors_1.AppError.badRequest('data.order_id is required');
            const order = (0, repos_1.getOrderRow)(orderId);
            if (!order)
                throw errors_1.AppError.notFound(`Order ${orderId} not found`);
            const amount = typeof event.data?.amount === 'number' ? event.data.amount : order.total_cents;
            db_1.db.prepare(`INSERT OR REPLACE INTO payments (id, order_id, amount, currency, status, created_at, raw)
         VALUES (?, ?, ?, ?, ?, ?, ?)`).run(event.id, orderId, amount, order.currency, 'succeeded', ts, JSON.stringify(event));
            (0, orders_1.setPaymentStatus)(orderId, 'paid');
            (0, orders_1.logEvent)(orderId, 'PAYMENT_SUCCEEDED', { payment_id: event.id, amount });
        }
    }
    catch (e) {
        db_1.db.prepare('DELETE FROM webhook_events WHERE id = ?').run(event.id);
        throw e;
    }
    return { received: true, idempotent: false, event_id: event.id };
}
//# sourceMappingURL=payments.js.map