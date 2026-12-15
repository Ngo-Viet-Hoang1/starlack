import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  AttachmentStatus,
  type Attachment,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ChannelAccessService } from '../channels/channel-access.service.js';
import {
  MAX_ATTACHMENT_BYTES,
  type ConfirmAttachmentInput,
  type PresignAttachmentInput,
} from './attachments.schemas.js';
import type {
  AttachmentDto,
  PresignAttachmentResponse,
} from './attachments.types.js';
import { StorageService } from '../storage/storage.service.js';

const PRESIGN_TTL_SECONDS = 300;

function normalizeContentType(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  return raw.split(';')[0]?.trim().toLowerCase() || undefined;
}

function toAttachmentDto(row: Attachment): AttachmentDto {
  return {
    id: row.id,
    channelId: row.channelId,
    messageId: row.messageId,
    uploaderId: row.uploaderId,
    objectKey: row.objectKey,
    mime: row.mime,
    size: row.size,
    status: row.status,
    createdAt: row.createdAt.toISOString(),
  };
}

@Injectable()
export class AttachmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ChannelAccessService,
    private readonly storage: StorageService,
  ) {}

  async presign(
    userId: string,
    input: PresignAttachmentInput,
  ): Promise<PresignAttachmentResponse> {
    await this.access.requireMembership(input.channelId, userId);

    const attachmentId = randomUUID();
    const objectKey = `channels/${input.channelId}/${attachmentId}`;

    const uploadUrl = await this.storage.presignPut({
      objectKey,
      mime: input.mime,
      size: input.size,
      expiresInSeconds: PRESIGN_TTL_SECONDS,
    });

    await this.prisma.attachment.create({
      data: {
        id: attachmentId,
        channelId: input.channelId,
        uploaderId: userId,
        objectKey,
        mime: input.mime,
        size: input.size,
        status: AttachmentStatus.PENDING,
      },
    });

    return {
      attachmentId,
      uploadUrl,
      objectKey,
      expiresIn: PRESIGN_TTL_SECONDS,
    };
  }

  async confirm(
    userId: string,
    attachmentId: string,
    input: ConfirmAttachmentInput,
  ): Promise<AttachmentDto> {
    const attachment = await this.prisma.attachment.findFirst({
      where: {
        id: attachmentId,
        channel: { deletedAt: null },
      },
    });

    if (!attachment || attachment.uploaderId !== userId) {
      throw new ForbiddenException('Cannot confirm this attachment', {
        errorCode: 'ATTACHMENT_ACCESS_DENIED',
      });
    }

    await this.access.requireMembership(attachment.channelId, userId);

    if (input.messageId !== undefined) {
      if (
        attachment.messageId !== null &&
        attachment.messageId !== input.messageId
      ) {
        throw new ConflictException(
          'Attachment is already linked to another message',
          { errorCode: 'ATTACHMENT_ALREADY_LINKED' },
        );
      }

      const message = await this.prisma.message.findFirst({
        where: {
          id: input.messageId,
          channelId: attachment.channelId,
          senderId: userId,
          deletedAt: null,
        },
        select: { id: true },
      });

      if (!message) {
        throw new BadRequestException(
          'Message does not exist in this channel or is not owned by you',
          { errorCode: 'INVALID_ATTACHMENT_MESSAGE' },
        );
      }
    }

    if (attachment.status === AttachmentStatus.CONFIRMED) {
      if (
        input.messageId !== undefined &&
        attachment.messageId !== input.messageId
      ) {
        const linked = await this.prisma.attachment.update({
          where: { id: attachment.id },
          data: { messageId: input.messageId },
        });
        return toAttachmentDto(linked);
      }
      return toAttachmentDto(attachment);
    }

    const head = await this.storage.headObject(attachment.objectKey);
    if (!head) {
      throw new BadRequestException('Uploaded object not found in storage', {
        errorCode: 'ATTACHMENT_NOT_UPLOADED',
      });
    }

    if (
      head.contentLength === undefined ||
      head.contentLength <= 0 ||
      head.contentLength > MAX_ATTACHMENT_BYTES ||
      head.contentLength !== attachment.size
    ) {
      throw new BadRequestException('Uploaded object size does not match', {
        errorCode: 'ATTACHMENT_SIZE_MISMATCH',
      });
    }

    const actualMime = normalizeContentType(head.contentType);
    if (actualMime !== attachment.mime) {
      throw new BadRequestException(
        'Uploaded object content type does not match',
        { errorCode: 'ATTACHMENT_MIME_MISMATCH' },
      );
    }

    const confirmed = await this.prisma.attachment.update({
      where: { id: attachment.id },
      data: {
        status: AttachmentStatus.CONFIRMED,
        ...(input.messageId !== undefined
          ? { messageId: input.messageId }
          : {}),
      },
    });

    return toAttachmentDto(confirmed);
  }
}
