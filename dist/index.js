"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const http_1 = __importDefault(require("http"));
const app_1 = require("./app");
const config_1 = require("./config");
const logger_1 = require("./core/logger");
const tracker_1 = require("./realtime/tracker");
const dispatch_1 = require("./services/dispatch");
const riders_1 = require("./services/riders");
const app = (0, app_1.createApp)();
const server = http_1.default.createServer(app);
// Background workers - never inside an HTTP request.
(0, tracker_1.startTracker)();
(0, dispatch_1.startDispatchWorker)();
// Riders silent for longer than the offline window are marked OFFLINE.
const offlineTimer = setInterval(() => {
    const marked = (0, riders_1.offlineScan)();
    if (marked.length > 0)
        logger_1.logger.info(`marked ${marked.length} rider(s) offline`);
}, 5000);
server.listen(config_1.config.port, () => {
    logger_1.logger.info(`Tomato Live listening on http://localhost:${config_1.config.port} (docs at /docs)`);
    logger_1.logger.info(`eval hooks ${config_1.config.enableEval ? 'ENABLED' : 'disabled'}`);
});
function shutdown(signal) {
    logger_1.logger.info(`received ${signal}, shutting down`);
    clearInterval(offlineTimer);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
//# sourceMappingURL=index.js.map