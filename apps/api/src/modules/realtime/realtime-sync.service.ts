import { Injectable } from '@nestjs/common';
import { encodeMessageCursor } from '../../common/pagination/cursor.js';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { MessageDto } from '../messages/messages.types.js';
import type { SyncPayload } from './realtime.schemas.js';

export interface SyncChannelResult {
  channelId: string;
  items: MessageDto[];
  hasMore: boolean;
  nextCursor: string | null;
}

interface AnchorRow {
  id: string;
  channelId: string;
  cursorCreatedAt: string;
}

interface RawSyncMessageRow {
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

function toMessageDto(row: RawSyncMessageRow): MessageDto {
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
export class RealtimeSyncService {
  constructor(private readonly prisma: PrismaService) {}

  async syncForUser(
    userId: string,
    payload: SyncPayload,
  ): Promise<SyncChannelResult[]> {
    // Deduplicate by channelId, keeping the last entry if the client sent duplicates.
    const requested = new Map<string, string>();
    for (const entry of payload.channels) {
      requested.set(entry.channelId, entry.lastMessageId);
    }

    const memberships = await this.prisma.channelMember.findMany({
      where: {
        userId,
        channelId: { in: [...requested.keys()] },
        channel: { deletedAt: null },
      },
      select: { channelId: true },
    });

    const allowedEntries = memberships.map((m) => ({
      channelId: m.channelId,
      lastMessageId: requested.get(m.channelId) ?? '',
    }));
    if (allowedEntries.length === 0) {
      return [];
    }

    // Batch-fetch all anchor messages in 1 query (do not filter deleted_at so deleted anchors still catch up).
    const anchorIds = [...new Set(allowedEntries.map((e) => e.lastMessageId))];
    const anchorRows = await this.prisma.$queryRaw<AnchorRow[]>(Prisma.sql`
      SELECT
        id,
        channel_id AS "channelId",
        to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorCreatedAt"
      FROM messages
      WHERE id IN (${Prisma.join(anchorIds.map((id) => Prisma.sql`${id}::uuid`))})
    `);

    const anchorById = new Map<string, AnchorRow>(
      anchorRows.map((row) => [row.id, row]),
    );

    const limit = payload.limit;
    const take = limit + 1;

    return Promise.all(
      allowedEntries.map(async ({ channelId, lastMessageId }) => {
        const anchor = anchorById.get(lastMessageId);
        // Reject anchors belonging to a different channel to prevent cross-channel probing.
        if (!anchor || anchor.channelId !== channelId) {
          return { channelId, items: [], hasMore: false, nextCursor: null };
        }

        const rows = await this.prisma.$queryRaw<
          RawSyncMessageRow[]
        >(Prisma.sql`
          SELECT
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
          FROM messages m
          JOIN users u ON u.id = m.sender_id
          WHERE m.channel_id = ${channelId}::uuid
            AND m.deleted_at IS NULL
            AND (m.created_at, m.id) > (${anchor.cursorCreatedAt}::timestamptz, ${anchor.id}::uuid)
          ORDER BY m.created_at ASC, m.id ASC
          LIMIT ${take}
        `);

        const hasMore = rows.length > limit;
        const pageRows = rows.slice(0, limit);
        const last = pageRows.at(-1);

        return {
          channelId,
          items: pageRows.map(toMessageDto),
          hasMore,
          nextCursor:
            hasMore && last
              ? encodeMessageCursor({
                  createdAt: last.cursorCreatedAt,
                  id: last.id,
                })
              : null,
        };
      }),
    );
  }
}
