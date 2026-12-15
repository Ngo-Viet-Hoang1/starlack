import { z } from 'zod';

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024; // 10 MiB

export const ALLOWED_ATTACHMENT_MIMES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'application/pdf',
  'text/plain',
] as const;

const allowedMimeSchema = z
  .string()
  .trim()
  .toLowerCase()
  .pipe(z.enum(ALLOWED_ATTACHMENT_MIMES));

export const presignAttachmentSchema = z.strictObject({
  channelId: z.uuid(),
  mime: allowedMimeSchema,
  size: z.number().int().min(1).max(MAX_ATTACHMENT_BYTES),
});
export type PresignAttachmentInput = z.infer<typeof presignAttachmentSchema>;

export const confirmAttachmentSchema = z
  .strictObject({
    messageId: z.uuid().optional(),
  })
  .optional()
  .default({});
export type ConfirmAttachmentInput = z.infer<typeof confirmAttachmentSchema>;
