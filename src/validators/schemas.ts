import { z } from 'zod';

export const idParamSchema = z.object({
  id: z.string().uuid('Invalid document id.'),
});

export const conversationParamSchema = z.object({
  conversationId: z.string().uuid('Invalid conversation id.'),
});

export const askBodySchema = z.object({
  documentId: z.string().uuid('Invalid document id.'),
  conversationId: z.string().uuid('Invalid conversation id.').optional(),
  question: z
    .string()
    .trim()
    .min(1, 'Please enter a question.')
    .max(1000, 'Questions are limited to 1000 characters.'),
});

export type AskBody = z.infer<typeof askBodySchema>;
