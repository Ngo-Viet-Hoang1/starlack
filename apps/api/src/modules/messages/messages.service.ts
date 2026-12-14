import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ChannelAccessService } from '../channels/channel-access.service.js';
import {
  MESSAGE_EVENTS_PUBLISHER,
  type MessageEventsPublisher,
} from './message-events.publisher.js';
import {
  type ListMessagesQuery,
  type SendMessageInput,
} from './messages.schemas.js';
import {
  decodeMessageCursor,
  encodeMessageCursor,
} from '../../common/pagination/cursor.js';
import type {
  MessageContext,
  MessageDto,
  MessagePage,
  SendMessageResult,
} from './messages.types.js';

const MESSAGE_SELECT = {
  id: true,
  channelId: true,
  content: true,
  clientMessageId: true,
  parentMessageId: true,
  createdAt: true,
  editedAt: true,
  deletedAt: true,
  sender: {
    select: {
      id: true,
      displayName: true,
    },
  },
} satisfies Prisma.MessageSelect;

type MessageRecord = Prisma.MessageGetPayload<{
  select: typeof MESSAGE_SELECT;
}>;

interface RawMessageRow {
  id: string;
  channelId: string;
  senderId: string;
  senderDisplayName: string;
  content: string;
  clientMessageId: string | null;
  parentMessageId: string | null;
  createdAt: Date;
  cursorCreatedAt: string;
  editedAt: Date | null;
}

const RAW_MESSAGE_COLUMNS = Prisma.sql`
  m.id,
  m.channel_id AS "channelId",
  m.sender_id AS "senderId",
  u."displayName" AS "senderDisplayName",
  m.content,
  m.client_message_id AS "clientMessageId",
  m.parent_message_id AS "parentMessageId",
  m.created_at AS "createdAt",
  to_char(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorCreatedAt",
  m.edited_at AS "editedAt"
`;

const RAW_MESSAGE_SELECT = Prisma.sql`
  SELECT ${RAW_MESSAGE_COLUMNS}
  FROM messages m
  JOIN users u ON u.id = m.sender_id
`;

function toCursor(row: Pick<RawMessageRow, 'cursorCreatedAt' | 'id'>): string {
  return encodeMessageCursor({ createdAt: row.cursorCreatedAt, id: row.id });
}

function toMessageDtoFromRecord(record: MessageRecord): MessageDto {
  return {
    id: record.id,
    channelId: record.channelId,
    sender: { id: record.sender.id, displayName: record.sender.displayName },
    content: record.content,
    clientMessageId: record.clientMessageId,
    parentMessageId: record.parentMessageId,
    createdAt: record.createdAt.toISOString(),
    editedAt: record.editedAt ? record.editedAt.toISOString() : null,
  };
}

function toMessageDtoFromRaw(row: RawMessageRow): MessageDto {
  return {
    id: row.id,
    channelId: row.channelId,
    sender: { id: row.senderId, displayName: row.senderDisplayName },
    content: row.content,
    clientMessageId: row.clientMessageId,
    parentMessageId: row.parentMessageId,
    createdAt: row.createdAt.toISOString(),
    editedAt: row.editedAt ? row.editedAt.toISOString() : null,
  };
}

@Injectable()
export class MessagesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ChannelAccessService,
    @Inject(MESSAGE_EVENTS_PUBLISHER)
    private readonly events: MessageEventsPublisher,
  ) {}

  async send(
    channelId: string,
    senderId: string,
    input: SendMessageInput,
  ): Promise<SendMessageResult> {
    if (input.clientMessageId !== undefined) {
      const existing = await this.prisma.message.findUnique({
        where: {
          senderId_clientMessageId: {
            senderId,
            clientMessageId: input.clientMessageId,
          },
        },
        select: MESSAGE_SELECT,
      });

      if (existing) {
        return this.resolveDuplicate(existing, channelId);
      }
    }

    if (input.parentMessageId !== undefined) {
      const parent = await this.prisma.message.findFirst({
        where: { id: input.parentMessageId, channelId, deletedAt: null },
        select: { id: true },
      });
      if (!parent) {
        throw new BadRequestException(
          'Parent message does not exist in this channel',
          { errorCode: 'INVALID_PARENT_MESSAGE' },
        );
      }
    }

    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const msg = await tx.message.create({
          data: {
            channelId,
            senderId,
            content: input.content,
            clientMessageId: input.clientMessageId ?? null,
            parentMessageId: input.parentMessageId ?? null,
          },
          select: MESSAGE_SELECT,
        });

        await tx.channel.update({
          where: { id: channelId },
          data: { updatedAt: msg.createdAt },
        });

        await tx.channelMember.updateMany({
          where: { channelId, userId: senderId },
          data: {
            lastReadMessageId: msg.id,
            lastReadAt: msg.createdAt,
          },
        });

        return msg;
      });

      const dto = toMessageDtoFromRecord(created);
      await this.events.publishMessageCreated(dto);
      return { message: dto, created: true };
    } catch (error) {
      if (
        input.clientMessageId !== undefined &&
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const raced = await this.prisma.message.findUnique({
          where: {
            senderId_clientMessageId: {
              senderId,
              clientMessageId: input.clientMessageId,
            },
          },
          select: MESSAGE_SELECT,
        });

        if (raced) {
          return this.resolveDuplicate(raced, channelId);
        }
      }
      throw error;
    }
  }

  async list(
    channelId: string,
    query: ListMessagesQuery,
  ): Promise<MessagePage> {
    const limit = query.limit;
    const take = limit + 1;

    let rows: RawMessageRow[];
    let orderedRows: RawMessageRow[];

    if (query.after) {
      const cursor = decodeMessageCursor(query.after);
      rows = await this.prisma.$queryRaw<RawMessageRow[]>(Prisma.sql`
        ${RAW_MESSAGE_SELECT}
        WHERE m.channel_id = ${channelId}::uuid
          AND m.deleted_at IS NULL
          AND (m.created_at, m.id) > (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)
        ORDER BY m.created_at ASC, m.id ASC
        LIMIT ${take}
      `);
      orderedRows = rows.slice(0, limit);
    } else if (query.before) {
      const cursor = decodeMessageCursor(query.before);
      rows = await this.prisma.$queryRaw<RawMessageRow[]>(Prisma.sql`
        ${RAW_MESSAGE_SELECT}
        WHERE m.channel_id = ${channelId}::uuid
          AND m.deleted_at IS NULL
          AND (m.created_at, m.id) < (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)
        ORDER BY m.created_at DESC, m.id DESC
        LIMIT ${take}
      `);
      // Queries using DESC return newest messages first.
      // Reverse them so the API always returns chronological order.
      orderedRows = rows.slice(0, limit).reverse();
    } else {
      rows = await this.prisma.$queryRaw<RawMessageRow[]>(Prisma.sql`
        ${RAW_MESSAGE_SELECT}
        WHERE m.channel_id = ${channelId}::uuid
          AND m.deleted_at IS NULL
        ORDER BY m.created_at DESC, m.id DESC
        LIMIT ${take}
      `);
      orderedRows = rows.slice(0, limit).reverse();
    }

    const hasMore = rows.length > limit;
    if (orderedRows.length === 0) {
      return {
        items: [],
        hasMore: false,
        nextCursor: null,
        newestCursor: null,
      };
    }

    const oldest = orderedRows[0];
    const newest = orderedRows.at(-1);
    const items = orderedRows.map(toMessageDtoFromRaw);

    let nextCursor: string | null = null;

    if (hasMore) {
      if (query.after && newest) {
        nextCursor = toCursor(newest);
      } else if (!query.after && oldest) {
        nextCursor = toCursor(oldest);
      }
    }
    const newestCursor = newest ? toCursor(newest) : null;

    return { items, hasMore, nextCursor, newestCursor };
  }

  async getContext(
    userId: string,
    messageId: string,
    limit: number,
  ): Promise<MessageContext> {
    const targetRows = await this.prisma.$queryRaw<RawMessageRow[]>(Prisma.sql`
      SELECT ${RAW_MESSAGE_COLUMNS}
      FROM messages m
      JOIN channels c ON c.id = m.channel_id
      JOIN users u ON u.id = m.sender_id
      WHERE m.id = ${messageId}::uuid
        AND m.deleted_at IS NULL
        AND c.deleted_at IS NULL
      LIMIT 1
    `);

    const target = targetRows[0];
    if (!target) {
      throw new ForbiddenException('You are not a member of this channel', {
        errorCode: 'NOT_A_CHANNEL_MEMBER',
      });
    }

    await this.access.requireMembership(target.channelId, userId);

    const beforeLimit = Math.floor(limit / 2);
    const afterLimit = limit - beforeLimit;

    const [olderRows, newerRows] = await Promise.all([
      this.prisma.$queryRaw<RawMessageRow[]>(Prisma.sql`
        ${RAW_MESSAGE_SELECT}
        WHERE m.channel_id = ${target.channelId}::uuid
          AND m.deleted_at IS NULL
          AND (m.created_at, m.id) < (${target.cursorCreatedAt}::timestamptz, ${target.id}::uuid)
        ORDER BY m.created_at DESC, m.id DESC
        LIMIT ${beforeLimit + 1}
      `),
      this.prisma.$queryRaw<RawMessageRow[]>(Prisma.sql`
        ${RAW_MESSAGE_SELECT}
        WHERE m.channel_id = ${target.channelId}::uuid
          AND m.deleted_at IS NULL
          AND (m.created_at, m.id) > (${target.cursorCreatedAt}::timestamptz, ${target.id}::uuid)
        ORDER BY m.created_at ASC, m.id ASC
        LIMIT ${afterLimit + 1}
      `),
    ]);

    const hasOlder = olderRows.length > beforeLimit;
    const hasNewer = newerRows.length > afterLimit;
    const combined = [
      ...olderRows.slice(0, beforeLimit).reverse(),
      target,
      ...newerRows.slice(0, afterLimit),
    ];
    const first = combined[0];
    const last = combined.at(-1);

    return {
      targetId: target.id,
      items: combined.map(toMessageDtoFromRaw),
      hasOlder,
      hasNewer,
      olderCursor: hasOlder && first ? toCursor(first) : null,
      newerCursor: hasNewer && last ? toCursor(last) : null,
    };
  }

  private resolveDuplicate(
    existing: MessageRecord,
    channelId: string,
  ): SendMessageResult {
    if (existing.channelId !== channelId) {
      throw new ConflictException(
        'clientMessageId already used in another channel',
        { errorCode: 'CLIENT_MESSAGE_ID_REUSED' },
      );
    }
    if (existing.deletedAt !== null) {
      throw new ConflictException(
        'Message with this clientMessageId was deleted',
        { errorCode: 'MESSAGE_DELETED' },
      );
    }
    return { message: toMessageDtoFromRecord(existing), created: false };
  }
}
