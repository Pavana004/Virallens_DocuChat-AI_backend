import { env } from '../config/env.js';
import { supabaseAdmin } from '../config/supabase.js';
import type { RetrievedChunk } from '../types/index.js';
import { assertDb } from '../utils/apiError.js';
import { toVectorLiteral } from '../utils/vector.js';
import { generateEmbedding } from './embeddingService.js';

export interface RetrievalResult {
  /** chunks at or above the similarity threshold, best first */
  chunks: RetrievedChunk[];
  /** best similarity seen, even if below the threshold (useful for tuning) */
  bestSimilarity: number | null;
}

/**
 * Embeds the query and runs pgvector cosine search, hard-filtered to the verified
 * user and ONE active document version. Chunks below SIMILARITY_THRESHOLD are dropped
 * so irrelevant context never reaches the model.
 */
export async function retrieveChunks(params: {
  userId: string;
  documentId: string;
  query: string;
}): Promise<RetrievalResult> {
  const embedding = await generateEmbedding(params.query, 'RETRIEVAL_QUERY');

  const { data, error } = await supabaseAdmin.rpc('match_document_chunks', {
    query_embedding: toVectorLiteral(embedding),
    p_user_id: params.userId,
    p_document_id: params.documentId,
    match_count: env.RETRIEVAL_TOP_K,
  });
  assertDb(error, 'match_document_chunks');

  const rows = (data ?? []) as RetrievedChunk[];
  const bestSimilarity = rows.length ? Math.max(...rows.map((r) => r.similarity)) : null;
  const chunks = rows.filter((r) => r.similarity >= env.SIMILARITY_THRESHOLD);

  if (env.NODE_ENV !== 'production') {
    // eslint-disable-next-line no-console
    console.log(
      `[retrieval] best=${bestSimilarity?.toFixed(3) ?? 'n/a'} threshold=${env.SIMILARITY_THRESHOLD} kept=${chunks.length}/${rows.length}`,
    );
  }
  return { chunks, bestSimilarity };
}
