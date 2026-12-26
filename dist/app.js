"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.createApp = createApp;
const express_1 = __importDefault(require("express"));
const path_1 = __importDefault(require("path"));
const swagger_ui_express_1 = __importDefault(require("swagger-ui-express"));
const config_1 = require("./config");
const errors_1 = require("./core/errors");
const rateLimit_1 = require("./core/rateLimit");
const geoStore_1 = require("./geo/geoStore");
const hub_1 = require("./realtime/hub");
const openapi_1 = require("./openapi");
const auth_1 = __importDefault(require("./routes/auth"));
const eval_1 = __importDefault(require("./routes/eval"));
const orders_1 = __importDefault(require("./routes/orders"));
const payments_1 = __importDefault(require("./routes/payments"));
const riders_1 = __importDefault(require("./routes/riders"));
const support_1 = __importDefault(require("./routes/support"));
function createApp() {
    const app = (0, express_1.default)();
    app.disable('x-powered-by');
    app.set('trust proxy', true);
    // Capture the raw body for HMAC signature verification of webhooks.
    app.use(express_1.default.json({
        limit: '2mb',
        verify: (req, _res, buf) => {
            req.rawBody = buf;
        },
    }));
    app.use((0, rateLimit_1.rateLimit)(config_1.config.rateLimitGlobalPerMin, 'global'));
    app.get('/health', (_req, res) => {
        res.json({
            status: 'ok',
            uptime_seconds: Math.round(process.uptime()),
            riders_tracked: geoStore_1.geo.size(),
            sse_subscribers: hub_1.hub.totalSubscribers(),
            eval_enabled: config_1.config.enableEval,
        });
    });
    // Public, non-sensitive client config for the dashboard (e.g. the browser
    // Maps key). Never expose server secrets here.
    app.get('/api/config', (_req, res) => {
        res.json({ google_maps_api_key: config_1.config.googleMapsApiKey });
    });
    // OpenAPI docs.
    app.get('/openapi.json', (_req, res) => res.json(openapi_1.openApiSpec));
    app.use('/docs', swagger_ui_express_1.default.serve, swagger_ui_express_1.default.setup(openapi_1.openApiSpec));
    app.use('/api/auth', (0, rateLimit_1.rateLimit)(config_1.config.rateLimitSensitivePerMin, 'auth'), auth_1.default);
    app.use('/api/orders', orders_1.default);
    app.use('/api/riders', riders_1.default);
    app.use('/api/payments', payments_1.default);
    app.use('/api/support', (0, rateLimit_1.rateLimit)(config_1.config.rateLimitSensitivePerMin, 'support'), support_1.default);
    app.use('/api/eval', eval_1.default);
    // Ops + live-tracking dashboard (static, no build step). Served from /public.
    app.use(express_1.default.static(path_1.default.join(__dirname, '..', 'public')));
    app.use(errors_1.notFoundHandler);
    app.use(errors_1.errorHandler);
    return app;
}
//# sourceMappingURL=app.js.map