import { getUserId } from '../middleware/auth.js';
import * as chat from '../services/chatService.js';
import { asyncHandler, ok } from '../utils/http.js';
import { askBodySchema, conversationParamSchema } from '../validators/schemas.js';

export const ask = asyncHandler(async (req, res) => {
  const body = askBodySchema.parse(req.body); // any userId in the body is ignored (not in schema)
  const result = await chat.ask({ userId: getUserId(req), ...body });
  ok(res, result);
});

export const getHistory = asyncHandler(async (req, res) => {
  const { conversationId } = conversationParamSchema.parse(req.params);
  ok(res, await chat.getConversation(getUserId(req), conversationId));
});

export const list = asyncHandler(async (req, res) => {
  ok(res, await chat.listConversations(getUserId(req)));
});
