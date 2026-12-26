"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.openApiSpec = void 0;
/**
 * OpenAPI 3.0 description of the Tomato Live API. Served at /openapi.json and
 * rendered by Swagger UI at /docs.
 */
exports.openApiSpec = {
    openapi: '3.0.3',
    info: {
        title: 'Tomato Live API',
        version: '1.0.0',
        description: 'Order dispatch, live tracking, payments and grounded AI support backend. ' +
            'Dispatch runs in a background worker; customers track orders over SSE.',
    },
    servers: [{ url: '/' }],
    tags: [
        { name: 'auth' },
        { name: 'orders' },
        { name: 'riders' },
        { name: 'payments' },
        { name: 'support' },
        { name: 'eval' },
    ],
    components: {
        securitySchemes: {
            bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
        },
        schemas: {
            Error: {
                type: 'object',
                properties: {
                    error: {
                        type: 'object',
                        properties: {
                            code: { type: 'string' },
                            message: { type: 'string' },
                            details: {},
                        },
                        required: ['code', 'message'],
                    },
                },
                required: ['error'],
            },
            OrderItem: {
                type: 'object',
                required: ['name', 'qty', 'price_cents'],
                properties: {
                    name: { type: 'string' },
                    qty: { type: 'integer', minimum: 1 },
                    price_cents: { type: 'integer', minimum: 0 },
                },
            },
            Order: {
                type: 'object',
                properties: {
                    id: { type: 'string' },
                    status: {
                        type: 'string',
                        enum: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'],
                    },
                    payment_status: { type: 'string', enum: ['pending', 'paid', 'failed', 'refunded'] },
                    customer_id: { type: 'string' },
                    restaurant_id: { type: 'string' },
                    rider_id: { type: 'string', nullable: true },
                    items: { type: 'array', items: { $ref: '#/components/schemas/OrderItem' } },
                    subtotal: { type: 'integer' },
                    delivery_fee: { type: 'integer' },
                    total: { type: 'integer' },
                    currency: { type: 'string' },
                    delivery: {
                        type: 'object',
                        properties: { lat: { type: 'number' }, lng: { type: 'number' } },
                    },
                },
            },
            Offer: {
                type: 'object',
                properties: {
                    offer_id: { type: 'string' },
                    order_id: { type: 'string' },
                    status: { type: 'string' },
                    distance_m: { type: 'number', nullable: true },
                    expires_at: { type: 'string', format: 'date-time' },
                },
            },
            EvalActorsRequest: {
                type: 'object',
                required: ['riders', 'restaurants', 'customers', 'near'],
                properties: {
                    riders: { type: 'integer' },
                    restaurants: { type: 'integer' },
                    customers: { type: 'integer' },
                    near: {
                        type: 'object',
                        required: ['lat', 'lng'],
                        properties: { lat: { type: 'number' }, lng: { type: 'number' } },
                    },
                    rider_capacity: { type: 'integer', default: 2 },
                },
            },
            EvalActorsResponse: {
                type: 'object',
                properties: {
                    riders: {
                        type: 'array',
                        items: {
                            type: 'object',
                            properties: { id: { type: 'string' }, token: { type: 'string' }, capacity: { type: 'integer' } },
                        },
                    },
                    restaurants: {
                        type: 'array',
                        items: { type: 'object', properties: { id: { type: 'string' }, token: { type: 'string' } } },
                    },
                    customers: {
                        type: 'array',
                        items: { type: 'object', properties: { id: { type: 'string' }, token: { type: 'string' } } },
                    },
                },
            },
        },
    },
    paths: {
        '/health': {
            get: { tags: ['eval'], summary: 'Health probe', responses: { '200': { description: 'OK' } } },
        },
        '/api/auth/register': {
            post: {
                tags: ['auth'],
                summary: 'Register a user',
                requestBody: {
                    required: true,
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                required: ['role', 'email', 'password'],
                                properties: {
                                    role: { type: 'string', enum: ['customer', 'restaurant', 'rider', 'admin'] },
                                    name: { type: 'string' },
                                    email: { type: 'string' },
                                    password: { type: 'string' },
                                },
                            },
                        },
                    },
                },
                responses: {
                    '201': { description: 'Created' },
                    '400': { description: 'Validation error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
                },
            },
        },
        '/api/auth/login': {
            post: {
                tags: ['auth'],
                summary: 'Log in',
                requestBody: {
                    required: true,
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                required: ['email', 'password'],
                                properties: { email: { type: 'string' }, password: { type: 'string' } },
                            },
                        },
                    },
                },
                responses: { '200': { description: 'Token + user' }, '401': { description: 'Bad credentials' } },
            },
        },
        '/api/auth/me': {
            get: {
                tags: ['auth'],
                summary: 'Current user',
                security: [{ bearerAuth: [] }],
                responses: { '200': { description: 'OK' } },
            },
        },
        '/api/orders': {
            post: {
                tags: ['orders'],
                summary: 'Create an order (idempotent)',
                security: [{ bearerAuth: [] }],
                parameters: [
                    { name: 'Idempotency-Key', in: 'header', required: true, schema: { type: 'string' } },
                ],
                requestBody: {
                    required: true,
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                required: ['restaurant_id', 'items', 'delivery'],
                                properties: {
                                    restaurant_id: { type: 'string' },
                                    items: { type: 'array', items: { $ref: '#/components/schemas/OrderItem' } },
                                    delivery: {
                                        type: 'object',
                                        properties: { lat: { type: 'number' }, lng: { type: 'number' } },
                                    },
                                },
                            },
                        },
                    },
                },
                responses: {
                    '201': { description: 'Order created', content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } } },
                    '400': { description: 'Validation error' },
                    '409': { description: 'Idempotency key conflict' },
                },
            },
        },
        '/api/orders/{id}': {
            get: {
                tags: ['orders'],
                summary: 'Get an order',
                security: [{ bearerAuth: [] }],
                parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                responses: {
                    '200': { description: 'Order', content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } } },
                    '403': { description: 'Forbidden' },
                    '404': { description: 'Not found' },
                },
            },
        },
        '/api/orders/{id}/status': {
            post: {
                tags: ['orders'],
                summary: 'Transition order status',
                security: [{ bearerAuth: [] }],
                parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                requestBody: {
                    required: true,
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                required: ['status'],
                                properties: {
                                    status: {
                                        type: 'string',
                                        enum: ['PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'],
                                    },
                                    reason: { type: 'string' },
                                },
                            },
                        },
                    },
                },
                responses: {
                    '200': { description: 'Updated order' },
                    '402': { description: 'Payment required' },
                    '409': { description: 'Illegal transition' },
                },
            },
        },
        '/api/orders/{id}/track': {
            get: {
                tags: ['orders'],
                summary: 'Live tracking (SSE stream: snapshot, status, location, eta)',
                security: [{ bearerAuth: [] }],
                parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                responses: { '200': { description: 'text/event-stream' } },
            },
        },
        '/api/orders/{id}/events': {
            get: {
                tags: ['orders'],
                summary: 'Order event audit trail',
                security: [{ bearerAuth: [] }],
                parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                responses: { '200': { description: 'OK' } },
            },
        },
        '/api/riders/{id}/location': {
            post: {
                tags: ['riders'],
                summary: 'Ingest a rider location ping',
                security: [{ bearerAuth: [] }],
                parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
                requestBody: {
                    required: true,
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                required: ['lat', 'lng'],
                                properties: { lat: { type: 'number' }, lng: { type: 'number' } },
                            },
                        },
                    },
                },
                responses: { '200': { description: 'Accepted' } },
            },
        },
        '/api/riders/{id}/offers': {
            get: {
                tags: ['riders'],
                summary: 'Open offers for a rider',
                security: [{ bearerAuth: [] }],
                parameters: [
                    { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
                    { name: 'all', in: 'query', required: false, schema: { type: 'string' } },
                ],
                responses: {
                    '200': {
                        description: 'Offers',
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    properties: { offers: { type: 'array', items: { $ref: '#/components/schemas/Offer' } } },
                                },
                            },
                        },
                    },
                },
            },
        },
        '/api/riders/{id}/offers/{offerId}/accept': {
            post: {
                tags: ['riders'],
                summary: 'Accept an offer',
                security: [{ bearerAuth: [] }],
                parameters: [
                    { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
                    { name: 'offerId', in: 'path', required: true, schema: { type: 'string' } },
                ],
                responses: {
                    '200': { description: 'Accepted' },
                    '409': { description: 'Offer expired / already assigned / at capacity' },
                },
            },
        },
        '/api/riders/{id}/offers/{offerId}/decline': {
            post: {
                tags: ['riders'],
                summary: 'Decline an offer',
                security: [{ bearerAuth: [] }],
                parameters: [
                    { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
                    { name: 'offerId', in: 'path', required: true, schema: { type: 'string' } },
                ],
                responses: { '200': { description: 'Declined' } },
            },
        },
        '/api/payments/webhook': {
            post: {
                tags: ['payments'],
                summary: 'Mock payment provider webhook (HMAC signed)',
                parameters: [
                    { name: 'X-Signature', in: 'header', required: true, schema: { type: 'string' } },
                ],
                requestBody: {
                    required: true,
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                required: ['id', 'type', 'data'],
                                properties: {
                                    id: { type: 'string' },
                                    type: { type: 'string', enum: ['payment.succeeded'] },
                                    data: {
                                        type: 'object',
                                        properties: { order_id: { type: 'string' }, amount: { type: 'integer' } },
                                    },
                                },
                            },
                        },
                    },
                },
                responses: {
                    '200': { description: 'Processed (or idempotent replay)' },
                    '400': { description: 'Bad request / stale timestamp' },
                    '401': { description: 'Invalid signature' },
                },
            },
        },
        '/api/support/ask': {
            post: {
                tags: ['support'],
                summary: 'Grounded support Q&A ("where is my order?", "why is it late?")',
                security: [{ bearerAuth: [] }],
                requestBody: {
                    required: true,
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                required: ['question'],
                                properties: { question: { type: 'string' }, order_id: { type: 'string' } },
                            },
                        },
                    },
                },
                responses: { '200': { description: 'Grounded answer with tools_used + data' } },
            },
        },
        '/api/support/classify-delay': {
            post: {
                tags: ['support'],
                summary: 'Ops: classify the delay reason for an order',
                security: [{ bearerAuth: [] }],
                requestBody: {
                    required: true,
                    content: {
                        'application/json': {
                            schema: {
                                type: 'object',
                                required: ['order_id'],
                                properties: { order_id: { type: 'string' } },
                            },
                        },
                    },
                },
                responses: { '200': { description: 'Delay classification' } },
            },
        },
        '/api/eval/actors': {
            post: {
                tags: ['eval'],
                summary: 'Provision riders, restaurants and customers (test hook)',
                requestBody: {
                    required: true,
                    content: { 'application/json': { schema: { $ref: '#/components/schemas/EvalActorsRequest' } } },
                },
                responses: {
                    '200': {
                        description: 'Actors with tokens',
                        content: { 'application/json': { schema: { $ref: '#/components/schemas/EvalActorsResponse' } } },
                    },
                    '403': { description: 'Eval hooks disabled' },
                },
            },
        },
    },
};
//# sourceMappingURL=openapi.js.map