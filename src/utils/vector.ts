/** pgvector text literal, accepted by PostgREST for vector columns and RPC args. */
export function toVectorLiteral(values: number[]): string {
  return `[${values.join(',')}]`;
}

/** L2-normalise (Gemini embeddings truncated below 3072 dims are not unit length). */
export function normalize(values: number[]): number[] {
  let sum = 0;
  for (const v of values) sum += v * v;
  const norm = Math.sqrt(sum);
  if (norm === 0) return values;
  return values.map((v) => v / norm);
}
