import { supabaseAdmin } from '../config/supabase.js';
import { ApiError } from '../utils/apiError.js';
import { asyncHandler } from '../utils/http.js';

/**
 * Verifies the Supabase access token server-side (signature + expiry + revocation
 * are checked by Supabase Auth) and derives the user id from it. Any user id sent by
 * the client in a body/query/param is ignored.
 */
export const requireAuth = asyncHandler(async (req, _res, next) => {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    throw new ApiError(401, 'UNAUTHORIZED', 'Missing access token.');
  }
  const token = header.slice('Bearer '.length).trim();
  if (!token) throw new ApiError(401, 'UNAUTHORIZED', 'Missing access token.');

  let result;
  try {
    result = await supabaseAdmin.auth.getUser(token);
  } catch {
    throw new ApiError(503, 'AUTH_UNAVAILABLE', 'Authentication service is unreachable. Please try again.');
  }

  const { data, error } = result;
  if (error || !data.user) {
    if (error && typeof error.status === 'number' && error.status >= 500) {
      throw new ApiError(503, 'AUTH_UNAVAILABLE', 'Authentication service is unavailable. Please try again.');
    }
    throw new ApiError(401, 'UNAUTHORIZED', 'Invalid or expired session. Please sign in again.');
  }

  req.user = { id: data.user.id, email: data.user.email ?? undefined };
  next();
});

/** Use inside controllers after requireAuth. */
export function getUserId(req: { user?: { id: string } }): string {
  if (!req.user) throw new ApiError(401, 'UNAUTHORIZED', 'Not authenticated.');
  return req.user.id;
}
