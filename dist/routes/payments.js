"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const errors_1 = require("../core/errors");
const payments_1 = require("../services/payments");
const router = (0, express_1.Router)();
/**
 * Mock payment provider webhook. Verifies X-Signature (HMAC-SHA256 of
 * `<t>.<rawBody>`), rejects forged/stale signatures, and processes events
 * idempotently by event id.
 */
router.post('/webhook', (0, errors_1.asyncHandler)((req, res) => {
    const raw = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');
    const result = (0, payments_1.handleWebhook)(raw, req.header('X-Signature'));
    res.status(200).json(result);
}));
exports.default = router;
//# sourceMappingURL=payments.js.map