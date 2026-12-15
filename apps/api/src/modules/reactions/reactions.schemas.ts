import { z } from 'zod';

export const emojiSchema = z.string().trim().min(1).max(32);

export const addReactionSchema = z.strictObject({
  emoji: emojiSchema,
});

export type AddReactionInput = z.infer<typeof addReactionSchema>;
