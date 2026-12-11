import cors from 'cors';
import express from 'express';
import * as helmetModule from 'helmet';
import { corsOrigins } from './config/env.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { globalLimiter } from './middleware/rateLimit.js';
import { router } from './routes/index.js';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1); // Render/Vercel proxies: needed for correct client IPs
  app.disable('x-powered-by');
  app.use(helmetModule.default());
  app.use(
    cors({
      origin: (origin, cb) => {
        // allow same-origin / curl (no Origin header) and the configured frontends
        if (!origin || corsOrigins.includes(origin)) return cb(null, true);
        cb(null, false);
      },
      methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Authorization', 'Content-Type'],
      maxAge: 600,
    }),
  );
  app.use(globalLimiter);
  app.use(express.json({ limit: '100kb' }));

  app.use('/api', router);
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
