import { supabaseAdmin } from '../config/supabase.js';
import type { ChatMessage, Citation, DocumentRow } from '../types/index.js';
import { ApiError, assertDb } from '../utils/apiError.js';
import { NOT_FOUND_ANSWER, generateAnswer } from './answerService.js';
import { getActiveVersion, getOwnedDocument } from './documentService.js';
import { retrieveChunks } from './retrievalService.js';

interface ConversationRow {
  id: string;
  user_id: string;
  document_id: string;
  created_at: string;
}

interface MessageRow {
  id: string;
  conversation_id: string;
  role: 'user' | 'assistant';
  content: string;
  citations: Citation[] | null;
  created_at: string;
}

const toMessage = (m: MessageRow): ChatMessage => ({
  id: m.id,
  role: m.role,
  content: m.content,
  citations: m.citations ?? [],
  createdAt: m.created_at,
});

async function getOwnedConversation(userId: string, conversationId: string): Promise<ConversationRow> {
  const { data, error } = await supabaseAdmin
    .from('conversations')
    .select('*')
    .eq('id', conversationId)
    .eq('user_id', userId)
    .maybeSingle();
  assertDb(error, 'get conversation');
  if (!data) throw new ApiError(404, 'CONVERSATION_NOT_FOUND', 'Conversation not found.');
  return data as ConversationRow;
}

export interface AskResult {
  conversationId: string;
  answer: string;
  citations: Citation[];
  foundInContext: boolean;
}

export async function ask(params: {
  userId: string;
  documentId: string;
  conversationId?: string;
  question: string;
}): Promise<AskResult> {
  const { userId, question } = params;

  // 1. ownership + resolve to the ACTIVE version of this document identity
  const requested = await getOwnedDocument(userId, params.documentId);
  const active: DocumentRow | null = await getActiveVersion(userId, requested);
  if (!active) {
    throw new ApiError(
      409,
      'DOCUMENT_NOT_READY',
      requested.status === 'failed'
        ? 'This document failed to process. Delete it and upload it again.'
        : 'This document is still being processed. Please try again in a moment.',
    );
  }

  // 2. conversation (existing must be owned and belong to the same document identity)
  let conversationId = params.conversationId;
  let history: { role: 'user' | 'assistant'; content: string }[] = [];

  if (conversationId) {
    const conversation = await getOwnedConversation(userId, conversationId);
    const convDoc = await getOwnedDocument(userId, conversation.document_id);
    if (convDoc.document_key !== active.document_key) {
      throw new ApiError(400, 'CONVERSATION_MISMATCH', 'This conversation belongs to a different document.');
    }
    const { data, error } = await supabaseAdmin
      .from('messages')
      .select('role, content')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: false })
      .limit(6);
    assertDb(error, 'load history');
    history = ((data ?? []) as { role: 'user' | 'assistant'; content: string }[]).reverse();
  }

  // 3. retrieval. Very short follow-ups ("and for 2023?") borrow the previous user question for context.
  const lastUser = [...history].reverse().find((m) => m.role === 'user');
  const retrievalQuery =
    lastUser && question.split(/\s+/).length < 8 ? `${lastUser.content}\n${question}` : question;

  const { chunks } = await retrieveChunks({ userId, documentId: active.id, query: retrievalQuery });

  // 4. answer (skip the model entirely when nothing relevant was retrieved)
  const result =
    chunks.length === 0
      ? { answer: NOT_FOUND_ANSWER, foundInContext: false, citations: [] as Citation[] }
      : await generateAnswer({ question, documentName: active.file_name, chunks, history });

  // 5. persist (after success, so failed attempts leave no half-conversations)
  if (!conversationId) {
    const { data, error } = await supabaseAdmin
      .from('conversations')
      .insert({ user_id: userId, document_id: active.id })
      .select('id')
      .single();
    assertDb(error, 'create conversation');
    conversationId = (data as { id: string }).id;
  }

  const now = Date.now();
  const { error: msgError } = await supabaseAdmin.from('messages').insert([
    {
      conversation_id: conversationId,
      role: 'user',
      content: question,
      citations: [],
      created_at: new Date(now).toISOString(),
    },
    {
      conversation_id: conversationId,
      role: 'assistant',
      content: result.answer,
      citations: result.citations,
      created_at: new Date(now + 1).toISOString(),
    },
  ]);
  assertDb(msgError, 'save messages');

  return {
    conversationId: conversationId!,
    answer: result.answer,
    citations: result.citations,
    foundInContext: result.foundInContext,
  };
}

export async function getConversation(userId: string, conversationId: string) {
  const conversation = await getOwnedConversation(userId, conversationId);
  const doc = await getOwnedDocument(userId, conversation.document_id);

  const { data, error } = await supabaseAdmin
    .from('messages')
    .select('*')
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: true });
  assertDb(error, 'load messages');

  return {
    conversation: {
      id: conversation.id,
      documentId: conversation.document_id,
      documentName: doc.file_name,
      createdAt: conversation.created_at,
    },
    messages: ((data ?? []) as MessageRow[]).map(toMessage),
  };
}

export async function listConversations(userId: string) {
  const { data, error } = await supabaseAdmin
    .from('conversations')
    .select('id, document_id, created_at, documents(file_name)')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(30);
  assertDb(error, 'list conversations');

  type Row = { id: string; document_id: string; created_at: string; documents: { file_name: string } | { file_name: string }[] | null };
  return ((data ?? []) as unknown as Row[]).map((r) => {
    const d = Array.isArray(r.documents) ? r.documents[0] : r.documents;
    return { id: r.id, documentId: r.document_id, documentName: d?.file_name ?? 'Document', createdAt: r.created_at };
  });
}
