import { Router } from 'express';
import { z } from 'zod';
import { authenticate, requireRole } from '../core/auth';
import { asyncHandler } from '../core/errors';
import { validateBody } from '../core/validate';
import { answerSupportQuestion, classifyDelay, phraseWithLlm } from '../services/support';
import { getOrderOrThrow } from '../services/orders';
import { AppError } from '../core/errors';

const router = Router();

const askSchema = z.object({
  question: z.string().min(1).max(500),
  order_id: z.string().min(1).optional(),
});

const classifySchema = z.object({ order_id: z.string().min(1) });

/**
 * Grounded support Q&A. Answers are assembled only from tool results over real
 * order data; the assistant never invents a status.
 */
router.post(
  '/ask',
  authenticate,
  validateBody(askSchema),
  asyncHandler(async (req, res) => {
    const { question, order_id } = req.body as z.infer<typeof askSchema>;
    const customerId = req.user!.role === 'customer' ? req.user!.id : undefined;
    const result = answerSupportQuestion(question, { orderId: order_id, customerId });
    if (result.answer && process.env.OPENAI_API_KEY) {
      result.answer = await phraseWithLlm(result.answer);
    }
    res.json(result);
  }),
);

/** Ops-facing delay classification for an order. */
router.post(
  '/classify-delay',
  authenticate,
  requireRole('admin', 'restaurant'),
  validateBody(classifySchema),
  asyncHandler((req, res) => {
    const { order_id } = req.body as z.infer<typeof classifySchema>;
    const order = getOrderOrThrow(order_id);
    if (req.user!.role === 'restaurant' && order.restaurant_id !== req.user!.id) {
      throw AppError.forbidden('You are not a party to this order');
    }
    res.json({ order_id, classification: classifyDelay(order) });
  }),
);

export default router;
