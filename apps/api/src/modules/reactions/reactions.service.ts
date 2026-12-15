import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ChannelAccessService } from '../channels/channel-access.service.js';
import {
  REACTION_EVENTS_PUBLISHER,
  type ReactionEventsPublisher,
} from './reaction-events.publisher.js';
import type { AddReactionResult } from './reactions.types.js';

@Injectable()
export class ReactionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ChannelAccessService,
    @Inject(REACTION_EVENTS_PUBLISHER)
    private readonly events: ReactionEventsPublisher,
  ) {}

  async add(
    userId: string,
    messageId: string,
    emoji: string,
  ): Promise<AddReactionResult> {
    const channelId = await this.requireMessageChannel(userId, messageId);

    const result = await this.prisma.reaction.createMany({
      data: [{ messageId, userId, emoji }],
      skipDuplicates: true,
    });

    const created = result.count === 1;
    if (created) {
      this.events.publishReactionUpdated({
        channelId,
        messageId,
        userId,
        emoji,
        action: 'added',
      });
    }

    return {
      reaction: { messageId, userId, emoji },
      created,
    };
  }

  async remove(
    userId: string,
    messageId: string,
    emoji: string,
  ): Promise<void> {
    const channelId = await this.requireMessageChannel(userId, messageId);

    const result = await this.prisma.reaction.deleteMany({
      where: { messageId, userId, emoji },
    });

    if (result.count === 1) {
      this.events.publishReactionUpdated({
        channelId,
        messageId,
        userId,
        emoji,
        action: 'removed',
      });
    }
  }

  // Uniform 403 for nonexistent, soft-deleted, or non-member messages to prevent ID enumeration.
  private async requireMessageChannel(
    userId: string,
    messageId: string,
  ): Promise<string> {
    const message = await this.prisma.message.findFirst({
      where: {
        id: messageId,
        deletedAt: null,
        channel: { deletedAt: null },
      },
      select: { channelId: true },
    });

    if (!message) {
      throw new ForbiddenException('You are not a member of this channel', {
        errorCode: 'NOT_A_CHANNEL_MEMBER',
      });
    }

    await this.access.requireMembership(message.channelId, userId);
    return message.channelId;
  }
}
