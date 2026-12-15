import { z } from 'zod';

export const typingPayloadSchema = z.strictObject({
  channelId: z.uuid(),
});
export type TypingPayload = z.infer<typeof typingPayloadSchema>;

export const syncPayloadSchema = z.strictObject({
  channels: z
    .array(
      z.strictObject({
        channelId: z.uuid(),
        lastMessageId: z.uuid(),
      }),
    )
    .min(1)
    .max(50),
  limit: z.number().int().min(1).max(100).default(50),
});
export type SyncPayload = z.infer<typeof syncPayloadSchema>;
