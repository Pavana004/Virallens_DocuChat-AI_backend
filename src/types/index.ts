export type DocumentStatus = 'processing' | 'ready' | 'failed' | 'superseded';

export interface DocumentRow {
  id: string;
  user_id: string;
  file_name: string;
  document_key: string;
  version: number;
  is_active: boolean;
  storage_path: string;
  file_size: number;
  file_hash: string;
  file_type: string;
  status: DocumentStatus;
  error_message: string | null;
  page_count: number | null;
  chunk_count: number | null;
  created_at: string;
}

/** What the API exposes (no storage path, no hash, no user id). */
export interface PublicDocument {
  id: string;
  fileName: string;
  fileType: string;
  fileSize: number;
  status: DocumentStatus;
  errorMessage: string | null;
  version: number;
  isActive: boolean;
  pageCount: number | null;
  chunkCount: number | null;
  createdAt: string;
}

export interface PdfPage {
  pageNumber: number;
  text: string;
}

export interface TextChunk {
  pageNumber: number;
  chunkIndex: number;
  content: string;
}

export interface RetrievedChunk {
  id: string;
  document_id: string;
  page_number: number;
  chunk_index: number;
  content: string;
  similarity: number;
}

export interface Citation {
  chunkId: string;
  documentId: string;
  sourceDocument: string;
  pageNumber: number;
  excerpt: string;
  similarity: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  citations: Citation[];
  createdAt: string;
}
