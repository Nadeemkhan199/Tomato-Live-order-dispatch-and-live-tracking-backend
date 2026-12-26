"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const zod_1 = require("zod");
const auth_1 = require("../core/auth");
const errors_1 = require("../core/errors");
const validate_1 = require("../core/validate");
const support_1 = require("../services/support");
const orders_1 = require("../services/orders");
const errors_2 = require("../core/errors");
const router = (0, express_1.Router)();
const askSchema = zod_1.z.object({
    question: zod_1.z.string().min(1).max(500),
    order_id: zod_1.z.string().min(1).optional(),
});
const classifySchema = zod_1.z.object({ order_id: zod_1.z.string().min(1) });
/**
 * Grounded support Q&A. Answers are assembled only from tool results over real
 * order data; the assistant never invents a status.
 */
router.post('/ask', auth_1.authenticate, (0, validate_1.validateBody)(askSchema), (0, errors_1.asyncHandler)(async (req, res) => {
    const { question, order_id } = req.body;
    const customerId = req.user.role === 'customer' ? req.user.id : undefined;
    const result = (0, support_1.answerSupportQuestion)(question, { orderId: order_id, customerId });
    if (result.answer && process.env.OPENAI_API_KEY) {
        result.answer = await (0, support_1.phraseWithLlm)(result.answer);
    }
    res.json(result);
}));
/** Ops-facing delay classification for an order. */
router.post('/classify-delay', auth_1.authenticate, (0, auth_1.requireRole)('admin', 'restaurant'), (0, validate_1.validateBody)(classifySchema), (0, errors_1.asyncHandler)((req, res) => {
    const { order_id } = req.body;
    const order = (0, orders_1.getOrderOrThrow)(order_id);
    if (req.user.role === 'restaurant' && order.restaurant_id !== req.user.id) {
        throw errors_2.AppError.forbidden('You are not a party to this order');
    }
    res.json({ order_id, classification: (0, support_1.classifyDelay)(order) });
}));
exports.default = router;
//# sourceMappingURL=support.js.map