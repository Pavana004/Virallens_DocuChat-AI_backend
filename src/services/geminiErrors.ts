import { ApiError } from '../utils/apiError.js';

function statusOf(err: unknown): number | undefined {
  if (err && typeof err === 'object') {
    const e = err as { status?: unknown; code?: unknown };
    if (typeof e.status === 'number') return e.status;
    if (typeof e.code === 'number') return e.code;
  }
  return undefined;
}

export function isRetryable(err: unknown): boolean {
  const s = statusOf(err);
  if (s === 429 || s === 500 || s === 503 || s === 504) return true;
  const msg = String((err as Error)?.message ?? '');
  return /ECONNRESET|ETIMEDOUT|fetch failed|UNAVAILABLE/i.test(msg);
}

/** Maps SDK errors to user-safe ApiErrors. */
export function toGeminiApiError(err: unknown, what: 'embedding' | 'answer'): ApiError {
  if (err instanceof ApiError) return err;
  const s = statusOf(err);
  // eslint-disable-next-line no-console
  console.error(`[gemini:${what}]`, (err as Error)?.message ?? err);
  if (s === 429) {
    return new ApiError(
      429,
      'AI_RATE_LIMITED',
      'The AI service quota or rate limit was reached (free tier). Please wait a minute and try again.',
    );
  }
  if (s === 401 || s === 403) {
    return new ApiError(502, 'AI_AUTH_FAILED', 'The AI service rejected the server API key. Contact the administrator.');
  }
  if (s === 404) {
    return new ApiError(502, 'AI_MODEL_UNAVAILABLE', 'The configured AI model was not found. Check GEMINI_*_MODEL.');
  }
  if (s === 503 || s === 500 || s === 504) {
    return new ApiError(503, 'AI_UNAVAILABLE', 'The AI service is temporarily overloaded. Please try again shortly.');
  }
  return new ApiError(502, 'AI_FAILED', `The AI service failed to produce a ${what}.`);
}

/** Exponential backoff for transient Gemini errors (429/5xx). */
export async function withRetry<T>(fn: () => Promise<T>, attempts = 4, baseDelayMs = 1500): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (!isRetryable(err) || i === attempts - 1) break;
      const delay = baseDelayMs * 2 ** i + Math.floor(Math.random() * 300);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastErr;
}
