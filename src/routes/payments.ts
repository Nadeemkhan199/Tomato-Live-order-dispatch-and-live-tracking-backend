import { Router } from 'express';
import { asyncHandler } from '../core/errors';
import { handleWebhook } from '../services/payments';

const router = Router();

/**
 * Mock payment provider webhook. Verifies X-Signature (HMAC-SHA256 of
 * `<t>.<rawBody>`), rejects forged/stale signatures, and processes events
 * idempotently by event id.
 */
router.post(
  '/webhook',
  asyncHandler((req, res) => {
    const raw = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');
    const result = handleWebhook(raw, req.header('X-Signature'));
    res.status(200).json(result);
  }),
);

export default router;
