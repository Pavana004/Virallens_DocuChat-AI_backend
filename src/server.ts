import { createApp } from './app.js';
import { env } from './config/env.js';
import { ensurePrivateBucket, failStuckDocuments } from './services/documentService.js';

const app = createApp();

const server = app.listen(env.PORT, () => {
  // eslint-disable-next-line no-console
  console.log(`DocuChat API listening on :${env.PORT} (${env.NODE_ENV}) | chat=${env.GEMINI_CHAT_MODEL} embed=${env.GEMINI_EMBEDDING_MODEL}@${env.GEMINI_EMBEDDING_DIMENSIONS}`);
});

// Housekeeping must never stop the server from starting.
void ensurePrivateBucket().catch((e) => console.warn('[startup] bucket check failed:', e?.message ?? e));
void failStuckDocuments().catch((e) => console.warn('[startup] sweep failed:', e?.message ?? e));

function shutdown(signal: string) {
  // eslint-disable-next-line no-console
  console.log(`${signal} received, shutting down`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', (r) => console.error('[unhandledRejection]', r));
