import { createHash, randomUUID } from "node:crypto";
import { env } from "../config/env.js";
import { supabaseAdmin } from "../config/supabase.js";
import type { DocumentRow, PublicDocument } from "../types/index.js";
import { ApiError, assertDb } from "../utils/apiError.js";
import { toVectorLiteral } from "../utils/vector.js";
import { chunkDocument } from "./chunkService.js";
import { generateEmbeddings } from "./embeddingService.js";
import { extractPdfText, hasPdfSignature } from "./pdfService.js";

const bucket = () => supabaseAdmin.storage.from("documents");

/** Documents currently being processed by THIS process (guards against double processing). */
const inFlight = new Set<string>();

export function toPublic(d: DocumentRow): PublicDocument {
  return {
    id: d.id,
    fileName: d.file_name,
    fileType: d.file_type,
    fileSize: Number(d.file_size),
    status: d.status,
    errorMessage: d.error_message,
    version: d.version,
    isActive: d.is_active,
    pageCount: d.page_count,
    chunkCount: d.chunk_count,
    createdAt: d.created_at,
  };
}

/** Document identity: same (case-insensitive, trimmed) file name = same document. */
export function documentKeyFor(fileName: string): string {
  return fileName.normalize("NFKC").trim().toLowerCase();
}

function sanitizeFileName(name: string): string {
  // multer decodes names as latin1; re-decode to recover UTF-8 names
  let decoded = name;
  try {
    decoded = Buffer.from(name, "latin1").toString("utf8");
    if (decoded.includes("�")) decoded = name;
  } catch {
    decoded = name;
  }
  const base = decoded.split(/[\\/]/).pop() ?? "document.pdf";
  return base.replace(/[\u0000-\u001f]/g, "").slice(0, 200) || "document.pdf";
}

export async function getOwnedDocument(
  userId: string,
  documentId: string,
): Promise<DocumentRow> {
  const { data, error } = await supabaseAdmin
    .from("documents")
    .select("*")
    .eq("id", documentId)
    .eq("user_id", userId)
    .maybeSingle();
  assertDb(error, "get document");
  // 404 (not 403) so the existence of other users' documents is never revealed.
  if (!data)
    throw new ApiError(404, "DOCUMENT_NOT_FOUND", "Document not found.");
  return data as DocumentRow;
}

export async function listDocuments(userId: string): Promise<PublicDocument[]> {
  const { data, error } = await supabaseAdmin
    .from("documents")
    .select("*")
    .eq("user_id", userId)
    .neq("status", "superseded")
    .order("created_at", { ascending: false });
  assertDb(error, "list documents");
  return ((data ?? []) as DocumentRow[]).map(toPublic);
}

/** The active, ready version for the same document identity as `doc` (or null). */
export async function getActiveVersion(
  userId: string,
  doc: DocumentRow,
): Promise<DocumentRow | null> {
  const { data, error } = await supabaseAdmin
    .from("documents")
    .select("*")
    .eq("user_id", userId)
    .eq("document_key", doc.document_key)
    .eq("is_active", true)
    .eq("status", "ready")
    .maybeSingle();
  assertDb(error, "get active version");
  return (data as DocumentRow | null) ?? null;
}

/**
 * Validates, stores and registers an uploaded PDF, then starts processing in the
 * background. Returns immediately with status "processing"; the client polls.
 */
export async function registerUpload(
  userId: string,
  file: Express.Multer.File,
): Promise<PublicDocument> {
  if (!file.buffer || file.size === 0) {
    throw new ApiError(400, "EMPTY_FILE", "The uploaded file is empty.");
  }
  if (!hasPdfSignature(file.buffer)) {
    throw new ApiError(
      415,
      "INVALID_PDF",
      "The file content is not a valid PDF.",
    );
  }

  const fileName = sanitizeFileName(file.originalname);
  const documentKey = documentKeyFor(fileName);
  const fileHash = createHash("sha256").update(file.buffer).digest("hex");

  // An identical upload is idempotent: return the existing document rather than
  // creating another version or reporting a conflict.
  const existing = await findActiveUpload(userId, fileHash);
  if (existing) return toPublic(existing);

  // Next version number for this identity.
  let version = 1;
  {
    const { data, error } = await supabaseAdmin
      .from("documents")
      .select("version")
      .eq("user_id", userId)
      .eq("document_key", documentKey)
      .order("version", { ascending: false })
      .limit(1);
    assertDb(error, "version lookup");
    if (data && data.length > 0)
      version = (data[0] as { version: number }).version + 1;
  }

  const id = randomUUID();
  const storagePath = `${userId}/${id}.pdf`; // private bucket; path is never exposed

  const up = await bucket().upload(storagePath, file.buffer, {
    contentType: "application/pdf",
    upsert: false,
  });
  if (up.error) {
    // eslint-disable-next-line no-console
    console.error("[storage] upload failed:", up.error.message);
    throw new ApiError(
      502,
      "STORAGE_FAILED",
      "The file could not be stored. Please try again.",
    );
  }

  const { data: inserted, error: insertError } = await supabaseAdmin
    .from("documents")
    .insert({
      id,
      user_id: userId,
      file_name: fileName,
      document_key: documentKey,
      version,
      is_active: false, // becomes active only after successful processing
      storage_path: storagePath,
      file_size: file.size,
      file_hash: fileHash,
      file_type: "pdf",
      status: "processing",
    })
    .select("*")
    .single();

  if (insertError || !inserted) {
    await bucket()
      .remove([storagePath])
      .catch(() => undefined);

    // Two requests can pass the duplicate check together. If the database
    // unique index wins the race, return the document created by the other
    // request instead of exposing a 409.
    if (insertError?.code === "23505") {
      const racedUpload = await findActiveUpload(userId, fileHash);
      if (racedUpload) return toPublic(racedUpload);
    }

    assertDb(
      insertError ?? { message: "insert returned no row" },
      "insert document",
    );
  }

  const row = inserted as DocumentRow;

  // Vercel can terminate detached work after the response is sent, so finish
  // processing before returning the upload result.
  await processDocument(row, file.buffer);
  return toPublic(await getOwnedDocument(userId, id));
}

async function findActiveUpload(
  userId: string,
  fileHash: string,
): Promise<DocumentRow | null> {
  const { data, error } = await supabaseAdmin
    .from("documents")
    .select("*")
    .eq("user_id", userId)
    .eq("file_hash", fileHash)
    .in("status", ["processing", "ready"])
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  assertDb(error, "duplicate check");
  return (data as DocumentRow | null) ?? null;
}

function userFacingMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return "Processing failed unexpectedly. Please try uploading again.";
}

/** extract -> chunk -> embed -> store -> activate. Marks "failed" (and cleans up chunks) on any error. */
export async function processDocument(
  doc: DocumentRow,
  buffer: Buffer,
): Promise<void> {
  if (inFlight.has(doc.id)) return;
  inFlight.add(doc.id);

  try {
    const pages = await extractPdfText(buffer);
    const chunks = chunkDocument(pages);
    if (chunks.length === 0) {
      throw new ApiError(
        422,
        "PDF_NO_TEXT",
        "No usable text was found in this PDF.",
      );
    }

    const embeddings = await generateEmbeddings(
      chunks.map((c) => c.content),
      "RETRIEVAL_DOCUMENT",
    );

    const rows = chunks.map((c, i) => ({
      document_id: doc.id,
      user_id: doc.user_id,
      content: c.content,
      page_number: c.pageNumber,
      chunk_index: c.chunkIndex,
      embedding: toVectorLiteral(embeddings[i]!),
    }));

    for (let i = 0; i < rows.length; i += 100) {
      const { error } = await supabaseAdmin
        .from("document_chunks")
        .insert(rows.slice(i, i + 100));
      assertDb(error, "insert chunks");
    }

    {
      const { error } = await supabaseAdmin
        .from("documents")
        .update({ page_count: pages.length, chunk_count: chunks.length })
        .eq("id", doc.id)
        .eq("user_id", doc.user_id);
      assertDb(error, "update counts");
    }

    // Atomic switch: new version becomes active, old ones superseded. If this fails the
    // previous version is still active and untouched.
    const { data: oldPaths, error: activateError } = await supabaseAdmin.rpc(
      "activate_document_version",
      {
        p_document_id: doc.id,
        p_user_id: doc.user_id,
      },
    );
    assertDb(activateError, "activate version");

    const stalePaths = ((oldPaths ?? []) as { storage_path: string }[]).map(
      (r) => r.storage_path,
    );
    if (stalePaths.length > 0) {
      const { error } = await bucket().remove(stalePaths);
      if (error) {
        // eslint-disable-next-line no-console
        console.warn(
          "[storage] could not remove superseded files:",
          error.message,
        );
      }
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(
      `[process] document ${doc.id} failed:`,
      (err as Error)?.message ?? err,
    );
    await supabaseAdmin
      .from("document_chunks")
      .delete()
      .eq("document_id", doc.id)
      .eq("user_id", doc.user_id);
    await supabaseAdmin
      .from("documents")
      .update({
        status: "failed",
        is_active: false,
        error_message: userFacingMessage(err),
      })
      .eq("id", doc.id)
      .eq("user_id", doc.user_id)
      .eq("status", "processing");
  } finally {
    inFlight.delete(doc.id);
  }
}

/**
 * Deletes a document IDENTITY: every version's file, chunks/embeddings, conversations and messages.
 * Order matters for safety: storage first (abort on failure, nothing else touched), then one
 * DELETE whose ON DELETE CASCADE removes chunks, conversations and messages atomically.
 * Retrying after a partial failure is safe (removing a missing object is not an error).
 */
export async function deleteDocument(
  userId: string,
  documentId: string,
): Promise<{ versionsDeleted: number }> {
  const doc = await getOwnedDocument(userId, documentId);

  const { data, error } = await supabaseAdmin
    .from("documents")
    .select("id, storage_path")
    .eq("user_id", userId)
    .eq("document_key", doc.document_key);
  assertDb(error, "list versions");
  const versions = (data ?? []) as { id: string; storage_path: string }[];

  const { error: storageError } = await bucket().remove(
    versions.map((v) => v.storage_path),
  );
  if (storageError) {
    // eslint-disable-next-line no-console
    console.error("[storage] delete failed:", storageError.message);
    throw new ApiError(
      502,
      "STORAGE_FAILED",
      "The file could not be removed from storage. Nothing was deleted; please retry.",
    );
  }

  const { error: deleteError } = await supabaseAdmin
    .from("documents")
    .delete()
    .eq("user_id", userId)
    .in(
      "id",
      versions.map((v) => v.id),
    );
  assertDb(deleteError, "delete documents");

  return { versionsDeleted: versions.length };
}

/** Short-lived signed URL (5 min) for viewing the original PDF; ownership already verified. */
export async function createViewUrl(
  userId: string,
  documentId: string,
): Promise<string> {
  const doc = await getOwnedDocument(userId, documentId);
  if (doc.status === "superseded") {
    throw new ApiError(
      410,
      "DOCUMENT_SUPERSEDED",
      "This version was replaced by a newer upload.",
    );
  }
  const { data, error } = await bucket().createSignedUrl(doc.storage_path, 300);
  if (error || !data)
    throw new ApiError(
      502,
      "STORAGE_FAILED",
      "Could not create a viewing link.",
    );
  return data.signedUrl;
}

/** On boot: anything stuck in "processing" (server restarted mid-job) can never finish - fail it. */
export async function failStuckDocuments(olderThanMinutes = 15): Promise<void> {
  const cutoff = new Date(Date.now() - olderThanMinutes * 60_000).toISOString();
  const { error } = await supabaseAdmin
    .from("documents")
    .update({
      status: "failed",
      error_message:
        "Processing was interrupted. Please upload the file again.",
    })
    .eq("status", "processing")
    .lt("created_at", cutoff);
  if (error) {
    // eslint-disable-next-line no-console
    console.warn("[startup] could not sweep stuck documents:", error.message);
  }
}

/** On boot: make sure the bucket exists and is PRIVATE. */
export async function ensurePrivateBucket(): Promise<void> {
  const name = env.SUPABASE_STORAGE_BUCKET;
  const { data, error } = await supabaseAdmin.storage.getBucket(name);
  if (error || !data) {
    const created = await supabaseAdmin.storage.createBucket(name, {
      public: false,
      fileSizeLimit: Math.floor(env.MAX_FILE_SIZE_MB * 1024 * 1024),
      allowedMimeTypes: ["application/pdf"],
    });
    if (created.error) {
      // eslint-disable-next-line no-console
      console.error(
        `[startup] storage bucket "${name}" missing and could not be created: ${created.error.message}`,
      );
    }
    return;
  }
  if (data.public) {
    // eslint-disable-next-line no-console
    console.warn(
      `[startup] bucket "${name}" was PUBLIC - switching it to private.`,
    );
    await supabaseAdmin.storage.updateBucket(name, { public: false });
  }
}
