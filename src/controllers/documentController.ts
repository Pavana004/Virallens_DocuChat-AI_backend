import { getUserId } from '../middleware/auth.js';
import * as documents from '../services/documentService.js';
import { ApiError } from '../utils/apiError.js';
import { asyncHandler, ok } from '../utils/http.js';
import { idParamSchema } from '../validators/schemas.js';

export const upload = asyncHandler(async (req, res) => {
  const userId = getUserId(req);
  if (!req.file) {
    throw new ApiError(400, 'NO_FILE', 'No file received. Send a PDF in the "file" field.');
  }
  const doc = await documents.registerUpload(userId, req.file);
  ok(res, doc, 202); // accepted - processing continues in the background
});

export const list = asyncHandler(async (req, res) => {
  ok(res, await documents.listDocuments(getUserId(req)));
});

export const get = asyncHandler(async (req, res) => {
  const { id } = idParamSchema.parse(req.params);
  const doc = await documents.getOwnedDocument(getUserId(req), id);
  ok(res, documents.toPublic(doc));
});

export const remove = asyncHandler(async (req, res) => {
  const { id } = idParamSchema.parse(req.params);
  const result = await documents.deleteDocument(getUserId(req), id);
  ok(res, { deleted: true, ...result });
});

export const viewUrl = asyncHandler(async (req, res) => {
  const { id } = idParamSchema.parse(req.params);
  const url = await documents.createViewUrl(getUserId(req), id);
  ok(res, { url, expiresInSeconds: 300 });
});
