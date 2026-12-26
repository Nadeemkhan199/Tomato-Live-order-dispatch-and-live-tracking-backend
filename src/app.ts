import express from 'express';
import path from 'path';
import swaggerUi from 'swagger-ui-express';
import { config } from './config';
import { errorHandler, notFoundHandler } from './core/errors';
import { rateLimit } from './core/rateLimit';
import { geo } from './geo/geoStore';
import { hub } from './realtime/hub';
import { openApiSpec } from './openapi';
import authRoutes from './routes/auth';
import evalRoutes from './routes/eval';
import orderRoutes from './routes/orders';
import paymentRoutes from './routes/payments';
import riderRoutes from './routes/riders';
import supportRoutes from './routes/support';

export function createApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);

  // Capture the raw body for HMAC signature verification of webhooks.
  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = buf;
      },
    }),
  );

  app.use(rateLimit(config.rateLimitGlobalPerMin, 'global'));

  app.get('/health', (_req, res) => {
    res.json({
      status: 'ok',
      uptime_seconds: Math.round(process.uptime()),
      riders_tracked: geo.size(),
      sse_subscribers: hub.totalSubscribers(),
      eval_enabled: config.enableEval,
    });
  });

  // Public, non-sensitive client config for the dashboard (e.g. the browser
  // Maps key). Never expose server secrets here.
  app.get('/api/config', (_req, res) => {
    res.json({ google_maps_api_key: config.googleMapsApiKey });
  });

  // OpenAPI docs.
  app.get('/openapi.json', (_req, res) => res.json(openApiSpec));
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec));

  app.use('/api/auth', rateLimit(config.rateLimitSensitivePerMin, 'auth'), authRoutes);
  app.use('/api/orders', orderRoutes);
  app.use('/api/riders', riderRoutes);
  app.use('/api/payments', paymentRoutes);
  app.use('/api/support', rateLimit(config.rateLimitSensitivePerMin, 'support'), supportRoutes);
  app.use('/api/eval', evalRoutes);

  // Ops + live-tracking dashboard (static, no build step). Served from /public.
  app.use(express.static(path.join(__dirname, '..', 'public')));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
