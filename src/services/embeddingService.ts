import { ai } from '../config/gemini.js';
import { env } from '../config/env.js';
import { ApiError } from '../utils/apiError.js';
import { normalize } from '../utils/vector.js';
import { toGeminiApiError, withRetry } from './geminiErrors.js';

export type EmbeddingTask = 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY';

// Small batches + a short pause keep us under free-tier per-minute token limits.
const BATCH_SIZE = 20;
const PAUSE_BETWEEN_BATCHES_MS = 500;

/**
 * Embeds many texts. Uses the SAME model and dimensionality for documents and
 * questions (only the task type differs, as Google recommends).
 */
export async function generateEmbeddings(
  texts: string[],
  taskType: EmbeddingTask = 'RETRIEVAL_DOCUMENT',
): Promise<number[][]> {
  const out: number[][] = [];

  for (let start = 0; start < texts.length; start += BATCH_SIZE) {
    const batch = texts.slice(start, start + BATCH_SIZE);

    let response;
    try {
      response = await withRetry(() =>
        ai.models.embedContent({
          model: env.GEMINI_EMBEDDING_MODEL,
          contents: batch,
          config: { taskType, outputDimensionality: env.GEMINI_EMBEDDING_DIMENSIONS },
        }),
      );
    } catch (err) {
      throw toGeminiApiError(err, 'embedding');
    }

    const embeddings = response.embeddings ?? [];
    if (embeddings.length !== batch.length) {
      throw new ApiError(502, 'AI_BAD_EMBEDDING', 'The AI service returned an unexpected number of embeddings.');
    }
    for (const e of embeddings) {
      const values = e.values;
      if (!values || values.length !== env.GEMINI_EMBEDDING_DIMENSIONS) {
        throw new ApiError(
          502,
          'AI_BAD_EMBEDDING',
          `Embedding has ${values?.length ?? 0} dimensions, expected ${env.GEMINI_EMBEDDING_DIMENSIONS}.`,
        );
      }
      out.push(normalize(values));
    }

    if (start + BATCH_SIZE < texts.length) {
      await new Promise((r) => setTimeout(r, PAUSE_BETWEEN_BATCHES_MS));
    }
  }

  return out;
}

export async function generateEmbedding(text: string, taskType: EmbeddingTask = 'RETRIEVAL_QUERY'): Promise<number[]> {
  const [embedding] = await generateEmbeddings([text], taskType);
  if (!embedding) throw new ApiError(502, 'AI_BAD_EMBEDDING', 'No embedding was returned.');
  return embedding;
}
