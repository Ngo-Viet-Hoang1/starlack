import type { AttachmentStatus } from '../../generated/prisma/client.js';

export interface PresignAttachmentResponse {
  attachmentId: string;
  uploadUrl: string;
  objectKey: string;
  expiresIn: number;
}

export interface AttachmentDto {
  id: string;
  channelId: string;
  messageId: string | null;
  uploaderId: string;
  objectKey: string;
  mime: string;
  size: number;
  status: AttachmentStatus;
  createdAt: string;
}
