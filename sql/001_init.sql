-- DocuChat AI - initial schema
-- Run this whole file once in the Supabase SQL Editor (Dashboard -> SQL Editor).
-- Safe to re-run: uses IF NOT EXISTS / CREATE OR REPLACE where possible.

------------------------------------------------------------------
-- Extensions
------------------------------------------------------------------
create extension if not exists vector;
create extension if not exists pgcrypto;

------------------------------------------------------------------
-- documents
-- One row per uploaded FILE VERSION.
--   document_key = normalised file name = the "document identity".
--   version      = 1, 2, 3 ... per (user_id, document_key).
--   is_active    = exactly one ready version per identity is active; only
--                  chunks of the active version are ever retrieved.
------------------------------------------------------------------
create table if not exists public.documents (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users(id) on delete cascade,
  file_name     text not null,
  document_key  text not null,
  version       integer not null default 1 check (version >= 1),
  is_active     boolean not null default false,
  storage_path  text not null,
  file_size     bigint not null check (file_size > 0),
  file_hash     text not null,
  file_type     text not null default 'pdf',
  status        text not null default 'processing'
                check (status in ('processing', 'ready', 'failed', 'superseded')),
  error_message text,
  page_count    integer,
  chunk_count   integer,
  created_at    timestamptz not null default now()
);

create index if not exists documents_user_created_idx
  on public.documents (user_id, created_at desc);

create unique index if not exists documents_identity_version_uidx
  on public.documents (user_id, document_key, version);

-- At most one active version per identity.
create unique index if not exists documents_one_active_uidx
  on public.documents (user_id, document_key) where is_active;

-- Prevents uploading the identical file twice (and double processing).
create unique index if not exists documents_dedupe_uidx
  on public.documents (user_id, file_hash) where status in ('processing', 'ready');

------------------------------------------------------------------
-- document_chunks
------------------------------------------------------------------
create table if not exists public.document_chunks (
  id           uuid primary key default gen_random_uuid(),
  document_id  uuid not null references public.documents(id) on delete cascade,
  user_id      uuid not null references auth.users(id) on delete cascade,
  content      text not null check (length(btrim(content)) > 0),
  page_number  integer not null check (page_number >= 1),
  chunk_index  integer not null check (chunk_index >= 0),
  embedding    vector(768) not null,
  created_at   timestamptz not null default now(),
  unique (document_id, chunk_index)
);

create index if not exists document_chunks_document_idx on public.document_chunks (document_id);
create index if not exists document_chunks_user_idx on public.document_chunks (user_id);

-- NOTE: no vector index is created here on purpose. Every query is filtered to
-- one user's single document (a few hundred rows), so an exact scan is fast AND
-- always returns the true top-k. See 002_optional_vector_index.sql.

------------------------------------------------------------------
-- conversations / messages
------------------------------------------------------------------
create table if not exists public.conversations (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users(id) on delete cascade,
  document_id  uuid not null references public.documents(id) on delete cascade,
  created_at   timestamptz not null default now()
);

create index if not exists conversations_user_created_idx
  on public.conversations (user_id, created_at desc);
create index if not exists conversations_document_idx on public.conversations (document_id);

create table if not exists public.messages (
  id               uuid primary key default gen_random_uuid(),
  conversation_id  uuid not null references public.conversations(id) on delete cascade,
  role             text not null check (role in ('user', 'assistant')),
  content          text not null,
  citations        jsonb not null default '[]'::jsonb,
  created_at       timestamptz not null default now()
);

create index if not exists messages_conversation_created_idx
  on public.messages (conversation_id, created_at);

------------------------------------------------------------------
-- API privileges
-- The backend uses the Supabase service-role key for all database access.
------------------------------------------------------------------
grant usage on schema public to service_role;
grant all privileges on table
  public.documents,
  public.document_chunks,
  public.conversations,
  public.messages
to service_role;

------------------------------------------------------------------
-- Row-Level Security
-- The Express backend uses the service-role key (bypasses RLS) and ALSO filters
-- by the verified user id on every query. RLS is the second line of defence if
-- anyone ever talks to PostgREST directly with the anon key.
--   * authenticated users may only READ their own documents/conversations/messages
--   * all writes go through the backend
--   * document_chunks (text + embeddings) has RLS on and NO policies = unreadable
------------------------------------------------------------------
alter table public.documents       enable row level security;
alter table public.document_chunks enable row level security;
alter table public.conversations   enable row level security;
alter table public.messages        enable row level security;

drop policy if exists "documents: owner can read" on public.documents;
create policy "documents: owner can read" on public.documents
  for select to authenticated using (auth.uid() = user_id);

drop policy if exists "conversations: owner can read" on public.conversations;
create policy "conversations: owner can read" on public.conversations
  for select to authenticated using (auth.uid() = user_id);

drop policy if exists "messages: owner can read" on public.messages;
create policy "messages: owner can read" on public.messages
  for select to authenticated using (
    exists (
      select 1 from public.conversations c
      where c.id = messages.conversation_id and c.user_id = auth.uid()
    )
  );

------------------------------------------------------------------
-- Private storage bucket (no public access, no storage policies => only the
-- service role can read/write objects).
------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('documents', 'documents', false, 10485760, array['application/pdf'])
on conflict (id) do update set public = false;

------------------------------------------------------------------
-- match_document_chunks: cosine-similarity search, hard-filtered by user and
-- (optionally) one document, restricted to ACTIVE, READY versions.
-- Exact scan inside the filtered set (CTE is materialized on purpose).
------------------------------------------------------------------
create or replace function public.match_document_chunks(
  query_embedding vector(768),
  p_user_id       uuid,
  p_document_id   uuid,
  match_count     int default 5
)
returns table (
  id           uuid,
  document_id  uuid,
  page_number  int,
  chunk_index  int,
  content      text,
  similarity   float
)
language sql
stable
as $$
  with candidates as materialized (
    select c.id, c.document_id, c.page_number, c.chunk_index, c.content, c.embedding
    from public.document_chunks c
    join public.documents d on d.id = c.document_id
    where c.user_id = p_user_id
      and d.user_id = p_user_id
      and d.is_active
      and d.status = 'ready'
      and (p_document_id is null or c.document_id = p_document_id)
  )
  select
    id, document_id, page_number, chunk_index, content,
    (1 - (embedding <=> query_embedding))::float as similarity
  from candidates
  order by embedding <=> query_embedding
  limit greatest(match_count, 1);
$$;

------------------------------------------------------------------
-- activate_document_version: atomically promotes a freshly processed version.
-- Runs in ONE transaction (a function body is atomic):
--   1. the new version becomes ready + active
--   2. older active/ready versions of the same identity become 'superseded'
--      and their chunks are deleted
-- If anything fails the previous version stays active and untouched.
-- Returns the storage paths of superseded versions so the backend can delete files.
------------------------------------------------------------------
create or replace function public.activate_document_version(
  p_document_id uuid,
  p_user_id     uuid
)
returns table (storage_path text)
language plpgsql
as $$
declare
  v_key text;
begin
  select document_key into v_key
  from public.documents
  where id = p_document_id and user_id = p_user_id and status = 'processing'
  for update;

  if v_key is null then
    raise exception 'document % not found or not in processing state', p_document_id
      using errcode = 'P0002';
  end if;

  -- serialise concurrent activations of the same identity
  perform 1 from public.documents
   where user_id = p_user_id and document_key = v_key
   for update;

  -- demote + supersede old versions first (keeps the one-active unique index happy)
  update public.documents
     set is_active = false, status = 'superseded'
   where user_id = p_user_id
     and document_key = v_key
     and id <> p_document_id
     and status = 'ready';

  delete from public.document_chunks dc
   using public.documents d
   where dc.document_id = d.id
     and d.user_id = p_user_id
     and d.document_key = v_key
     and d.status = 'superseded';

  update public.documents
     set is_active = true, status = 'ready', error_message = null
   where id = p_document_id;

  return query
    select d.storage_path from public.documents d
    where d.user_id = p_user_id and d.document_key = v_key and d.status = 'superseded';
end;
$$;

-- These functions take a user id as a parameter, so they must NEVER be callable
-- with the anon / authenticated keys. Only the backend (service role) may call them.
revoke all on function public.match_document_chunks(vector, uuid, uuid, int) from public, anon, authenticated;
revoke all on function public.activate_document_version(uuid, uuid) from public, anon, authenticated;
grant execute on function public.match_document_chunks(vector, uuid, uuid, int) to service_role;
grant execute on function public.activate_document_version(uuid, uuid) to service_role;
