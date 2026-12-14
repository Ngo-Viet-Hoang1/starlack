import { ForbiddenException, Injectable } from '@nestjs/common';
import type { ChannelRole, ChannelType } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';

export interface ChannelMembership {
  channelId: string;
  channelType: ChannelType;
  role: ChannelRole;
}

@Injectable()
export class ChannelAccessService {
  constructor(private readonly prisma: PrismaService) {}

  // Uniform 403 for nonexistent, soft-deleted, or non-member channels to prevent ID enumeration.
  async requireMembership(
    channelId: string,
    userId: string,
  ): Promise<ChannelMembership> {
    const row = await this.prisma.channelMember.findFirst({
      where: {
        channelId,
        userId,
        channel: { deletedAt: null },
      },
      select: {
        channelId: true,
        role: true,
        channel: { select: { type: true } },
      },
    });

    if (!row) {
      throw new ForbiddenException('You are not a member of this channel', {
        errorCode: 'NOT_A_CHANNEL_MEMBER',
      });
    }

    return {
      channelId: row.channelId,
      channelType: row.channel.type,
      role: row.role,
    };
  }
}
