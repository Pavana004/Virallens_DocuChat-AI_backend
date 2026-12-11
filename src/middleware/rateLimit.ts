import type { RequestHandler } from 'express';
import { createRequire } from 'node:module';
import type { Options as RateLimitOptions } from 'express-rate-limit';

const require = createRequire(import.meta.url);
const rateLimit = require('express-rate-limit') as (
  options?: Partial<RateLimitOptions>,
) => RequestHandler;

function limiter(opts: { windowMs: number; limit: number; message: string }) {
  return rateLimit({
    windowMs: opts.windowMs,
    limit: opts.limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    // These limiters run AFTER requireAuth, so key by the verified user id.
    keyGenerator: (req) => req.user?.id ?? 'anonymous',
    handler: (_req, res) => {
      res.status(429).json({ success: false, error: { code: 'RATE_LIMITED', message: opts.message } });
    },
  });
}

export const uploadLimiter = limiter({
  windowMs: 60 * 60 * 1000,
  limit: 20,
  message: 'Upload limit reached (20 per hour). Please try again later.',
});

export const chatLimiter = limiter({
  windowMs: 60 * 1000,
  limit: 15,
  message: 'You are asking questions too quickly. Please wait a moment.',
});

/** Coarse per-IP guard for the whole API (runs before auth). */
export const globalLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 300,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: (_req, res) => {
    res.status(429).json({ success: false, error: { code: 'RATE_LIMITED', message: 'Too many requests.' } });
  },
});
