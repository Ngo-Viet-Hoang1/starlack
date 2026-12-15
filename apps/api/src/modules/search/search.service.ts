import { Injectable } from '@nestjs/common';
import {
  decodeMessageCursor,
  encodeMessageCursor,
} from '../../common/pagination/cursor.js';
import { ChannelType, Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ChannelAccessService } from '../channels/channel-access.service.js';
import type { SearchMessagesQuery } from './search.schemas.js';
import type { SearchHitDto, SearchMessagesPage } from './search.types.js';

interface RawSearchRow {
  id: string;
  channelId: string;
  channelName: string | null;
  channelType: string;
  senderId: string;
  senderDisplayName: string;
  content: string;
  createdAt: Date;
  cursorCreatedAt: string;
}

const DB_CHANNEL_TYPE_MAP: Record<string, ChannelType> = {
  public: ChannelType.PUBLIC,
  private: ChannelType.PRIVATE,
  dm: ChannelType.DM,
};

export function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, '\\$&');
}

function toSearchHitDto(row: RawSearchRow): SearchHitDto {
  const channelType = DB_CHANNEL_TYPE_MAP[row.channelType];
  if (!channelType) {
    throw new Error(`Unexpected channel_type from DB: ${row.channelType}`);
  }

  return {
    id: row.id,
    channelId: row.channelId,
    channelName: row.channelName,
    channelType,
    sender: {
      id: row.senderId,
      displayName: row.senderDisplayName,
    },
    content: row.content,
    createdAt: row.createdAt.toISOString(),
  };
}

@Injectable()
export class SearchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ChannelAccessService,
  ) {}

  async search(
    userId: string,
    query: SearchMessagesQuery,
  ): Promise<SearchMessagesPage> {
    if (query.channelId) {
      await this.access.requireMembership(query.channelId, userId);
    }

    const cursor = query.before
      ? decodeMessageCursor(query.before)
      : undefined;

    const pattern = `%${escapeLikePattern(query.q)}%`;
    const take = query.limit + 1;

    const channelFilter = query.channelId
      ? Prisma.sql`AND m.channel_id = ${query.channelId}::uuid`
      : Prisma.empty;

    const cursorFilter = cursor
      ? Prisma.sql`AND (m.created_at, m.id) < (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`
      : Prisma.empty;

    const rows = await this.prisma.$queryRaw<RawSearchRow[]>(Prisma.sql`
      SELECT
        m.id,
        m.channel_id AS "channelId",
        c.name AS "channelName",
        c.type::text AS "channelType",
        m.sender_id AS "senderId",
        u."displayName" AS "senderDisplayName",
        m.content,
        m.created_at AS "createdAt",
        to_char(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorCreatedAt"
      FROM messages m
      JOIN channel_members cm
        ON cm.channel_id = m.channel_id
       AND cm.user_id = ${userId}::uuid
      JOIN channels c
        ON c.id = m.channel_id
      JOIN users u
        ON u.id = m.sender_id
      WHERE m.deleted_at IS NULL
        AND c.deleted_at IS NULL
        AND m.content ILIKE ${pattern} ESCAPE '\\'
        ${channelFilter}
        ${cursorFilter}
      ORDER BY m.created_at DESC, m.id DESC
      LIMIT ${take}
    `);

    const hasMore = rows.length > query.limit;
    const pageRows = rows.slice(0, query.limit);
    const last = pageRows.at(-1);

    return {
      items: pageRows.map(toSearchHitDto),
      hasMore,
      nextCursor:
        hasMore && last
          ? encodeMessageCursor({
              createdAt: last.cursorCreatedAt,
              id: last.id,
            })
          : null,
    };
  }
}
