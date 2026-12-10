-- OPTIONAL. Only run this if you ever search across MANY documents at once
-- (p_document_id = null) and the total number of chunks reaches hundreds of
-- thousands.
--
-- Why it is not in 001: the app always searches ONE document (a few hundred
-- chunks). An approximate HNSW index applies filters AFTER the index scan, so
-- with a user/document filter it can return fewer than k rows. The exact scan in
-- match_document_chunks() is both fast enough and always correct for this use.
--
-- If you do add it, enable iterative scans (pgvector >= 0.8):
--   set hnsw.iterative_scan = relaxed_order;
-- and rewrite match_document_chunks() without the materialized CTE.

create index if not exists document_chunks_embedding_hnsw_idx
  on public.document_chunks
  using hnsw (embedding vector_cosine_ops);
