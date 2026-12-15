import { z } from 'zod';

export const searchMessagesQuerySchema = z.object({
  q: z.string().trim().min(2).max(100),
  channelId: z.uuid().optional(),
  before: z.string().min(1).max(256).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export type SearchMessagesQuery = z.infer<typeof searchMessagesQuerySchema>;
