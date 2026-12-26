import http from 'http';
import { createApp } from './app';
import { config } from './config';
import { logger } from './core/logger';
import { startTracker } from './realtime/tracker';
import { startDispatchWorker } from './services/dispatch';
import { offlineScan } from './services/riders';

const app = createApp();
const server = http.createServer(app);

// Background workers - never inside an HTTP request.
startTracker();
startDispatchWorker();

// Riders silent for longer than the offline window are marked OFFLINE.
const offlineTimer = setInterval(() => {
  const marked = offlineScan();
  if (marked.length > 0) logger.info(`marked ${marked.length} rider(s) offline`);
}, 5000);

server.listen(config.port, () => {
  logger.info(`Tomato Live listening on http://localhost:${config.port} (docs at /docs)`);
  logger.info(`eval hooks ${config.enableEval ? 'ENABLED' : 'disabled'}`);
});

function shutdown(signal: string) {
  logger.info(`received ${signal}, shutting down`);
  clearInterval(offlineTimer);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
