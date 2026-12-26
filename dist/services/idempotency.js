"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.requestHash = requestHash;
exports.lookupIdempotency = lookupIdempotency;
exports.saveIdempotency = saveIdempotency;
const crypto_1 = __importDefault(require("crypto"));
const db_1 = require("../db");
const errors_1 = require("../core/errors");
const ids_1 = require("../core/ids");
function requestHash(body) {
    return crypto_1.default.createHash('sha256').update(JSON.stringify(body ?? {})).digest('hex');
}
/**
 * Returns the stored response for a replayed request, or null on first use.
 * Throws if the same key is reused with a different payload.
 */
function lookupIdempotency(key, endpoint, hash) {
    const row = db_1.db.prepare('SELECT * FROM idempotency_keys WHERE key = ?').get(key);
    if (!row)
        return null;
    if (row.endpoint !== endpoint || row.request_hash !== hash) {
        throw errors_1.AppError.conflict('idempotency_conflict', 'Idempotency-Key was reused with a different request body');
    }
    return { status_code: row.status_code, body: JSON.parse(row.response_body) };
}
function saveIdempotency(key, endpoint, hash, statusCode, body) {
    db_1.db.prepare(`INSERT OR REPLACE INTO idempotency_keys (key, endpoint, request_hash, status_code, response_body, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`).run(key, endpoint, hash, statusCode, JSON.stringify(body), (0, ids_1.now)());
}
//# sourceMappingURL=idempotency.js.map