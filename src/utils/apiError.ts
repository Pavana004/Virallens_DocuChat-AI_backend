export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Turns a Supabase/PostgREST error object into an ApiError (or does nothing if there is no error). */
export function assertDb(error: { message: string; code?: string } | null, context: string): void {
  if (!error) return;
  const msg = error.message ?? '';
  // eslint-disable-next-line no-console
  console.error(`[db] ${context}: ${msg} (${error.code ?? 'no-code'})`);
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|ETIMEDOUT|network/i.test(msg)) {
    throw new ApiError(503, 'DB_UNAVAILABLE', 'The database is temporarily unavailable. Please try again.');
  }
  if (error.code === '23505') {
    throw new ApiError(409, 'CONFLICT', 'That record already exists.');
  }
  throw new ApiError(500, 'DB_ERROR', 'A database error occurred.');
}
