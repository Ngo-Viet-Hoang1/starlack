import { z } from 'zod';

export const sendMessageSchema = z.strictObject({
  content: z.string().trim().min(1).max(4000),
  clientMessageId: z.string().trim().min(1).max(64).optional(),
  parentMessageId: z.uuid().optional(),
});
export type SendMessageInput = z.infer<typeof sendMessageSchema>;

export const listMessagesQuerySchema = z
  .object({
    before: z.string().min(1).max(256).optional(),
    after: z.string().min(1).max(256).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .refine((v) => !(v.before && v.after), {
    message: 'before and after cannot be used together',
  });
export type ListMessagesQuery = z.infer<typeof listMessagesQuerySchema>;

export const messageContextQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type MessageContextQuery = z.infer<typeof messageContextQuerySchema>;
