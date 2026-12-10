import { Router } from 'express';
import * as chat from '../controllers/chatController.js';
import * as documents from '../controllers/documentController.js';
import { health } from '../controllers/healthController.js';
import { requireAuth } from '../middleware/auth.js';
import { chatLimiter, uploadLimiter } from '../middleware/rateLimit.js';
import { pdfUpload } from '../middleware/upload.js';

export const router = Router();

router.get('/health', health);

// Documents
router.post('/documents/upload', requireAuth, uploadLimiter, pdfUpload, documents.upload);
router.get('/documents', requireAuth, documents.list);
router.get('/documents/:id', requireAuth, documents.get);
router.get('/documents/:id/url', requireAuth, documents.viewUrl);
router.delete('/documents/:id', requireAuth, documents.remove);

// Chat
router.post('/chat/ask', requireAuth, chatLimiter, chat.ask);
router.get('/chat', requireAuth, chat.list);
router.get('/chat/:conversationId', requireAuth, chat.getHistory);
