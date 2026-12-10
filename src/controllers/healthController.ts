import { supabaseAdmin } from '../config/supabase.js';
import { asyncHandler, ok } from '../utils/http.js';

export const health = asyncHandler(async (req, res) => {
  const base = { status: 'ok', uptimeSeconds: Math.round(process.uptime()), timestamp: new Date().toISOString() };

  if (req.query.deep === '1') {
    const { error } = await supabaseAdmin.from('documents').select('id', { head: true, count: 'exact' }).limit(1);
    if (error) {
      res.status(503).json({
        success: false,
        error: { code: 'DB_UNAVAILABLE', message: 'Database check failed.' },
        data: { ...base, status: 'degraded' },
      });
      return;
    }
    ok(res, { ...base, database: 'ok' });
    return;
  }
  ok(res, base);
});
