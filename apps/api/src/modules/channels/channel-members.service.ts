import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ChannelRole, ChannelType } from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { ChannelMembership } from './channel-access.service.js';
import {
  CHANNEL_MEMBERSHIP_EVENTS,
  type ChannelMembershipEvents,
} from './channel-membership.events.js';
import type { AddMembersInput, MarkReadInput } from './channels.schemas.js';
import { ChannelsService } from './channels.service.js';
import type { ChannelDetail, ChannelMemberDto } from './channels.types.js';

@Injectable()
export class ChannelMembersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly channels: ChannelsService,
    @Inject(CHANNEL_MEMBERSHIP_EVENTS)
    private readonly membershipEvents: ChannelMembershipEvents,
  ) {}

  listMembers(userId: string, channelId: string): Promise<ChannelMemberDto[]> {
    return this.channels.getDetail(userId, channelId).then((d) => d.members);
  }

  async addMembers(
    actorId: string,
    membership: ChannelMembership,
    input: AddMembersInput,
  ): Promise<ChannelDetail> {
    const userIds = [...new Set(input.userIds)];
    const users = await this.prisma.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true },
    });

    if (users.length !== userIds.length) {
      throw new BadRequestException('One or more members do not exist', {
        errorCode: 'UNKNOWN_MEMBER',
      });
    }

    await this.prisma.channelMember.createMany({
      data: userIds.map((userId) => ({
        channelId: membership.channelId,
        userId,
        role: ChannelRole.MEMBER,
      })),
      skipDuplicates: true,
    });

    this.membershipEvents.membersAdded(membership.channelId, userIds);

    return this.channels.getDetail(actorId, membership.channelId);
  }

  async removeMember(
    actorId: string,
    membership: ChannelMembership,
    targetUserId: string,
  ): Promise<void> {
    if (targetUserId === actorId) {
      throw new BadRequestException(
        'Use the leave endpoint to leave this channel',
        { errorCode: 'USE_LEAVE_ENDPOINT' },
      );
    }

    const target = await this.prisma.channelMember.findUnique({
      where: {
        channelId_userId: {
          channelId: membership.channelId,
          userId: targetUserId,
        },
      },
      select: { role: true },
    });

    if (!target) {
      throw new NotFoundException('Member not found', {
        errorCode: 'MEMBER_NOT_FOUND',
      });
    }

    if (target.role === ChannelRole.OWNER) {
      throw new ConflictException('The owner cannot be removed', {
        errorCode: 'OWNER_CANNOT_BE_REMOVED',
      });
    }

    if (
      membership.role === ChannelRole.ADMIN &&
      target.role !== ChannelRole.MEMBER
    ) {
      throw new ForbiddenException('Admins can only remove members', {
        errorCode: 'INSUFFICIENT_CHANNEL_ROLE',
      });
    }

    const deleted = await this.prisma.channelMember.deleteMany({
      where: {
        channelId: membership.channelId,
        userId: targetUserId,
      },
    });

    if (deleted.count === 0) {
      throw new NotFoundException('Member not found', {
        errorCode: 'MEMBER_NOT_FOUND',
      });
    }

    this.membershipEvents.memberRemoved(membership.channelId, targetUserId);
  }

  async leave(userId: string, membership: ChannelMembership): Promise<void> {
    if (membership.channelType === ChannelType.DM) {
      throw new ConflictException('Direct channels cannot be left', {
        errorCode: 'CANNOT_LEAVE_DIRECT',
      });
    }

    await this.prisma.$transaction(async (tx) => {
      // Lock the channel row so concurrent joins/transfers/leaves serialize cleanly.
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id
        FROM channels
        WHERE id = ${membership.channelId}::uuid
          AND deleted_at IS NULL
        FOR UPDATE
      `;
      if (locked.length === 0) {
        throw new ForbiddenException('You are not a member of this channel', {
          errorCode: 'NOT_A_CHANNEL_MEMBER',
        });
      }

      const current = await tx.channelMember.findUnique({
        where: {
          channelId_userId: {
            channelId: membership.channelId,
            userId,
          },
        },
        select: { role: true },
      });

      if (!current) {
        throw new ForbiddenException('You are not a member of this channel', {
          errorCode: 'NOT_A_CHANNEL_MEMBER',
        });
      }

      if (current.role === ChannelRole.OWNER) {
        const others = await tx.channelMember.count({
          where: { channelId: membership.channelId, userId: { not: userId } },
        });

        if (others > 0) {
          throw new ConflictException(
            'Transfer ownership before leaving this channel',
            { errorCode: 'OWNER_MUST_TRANSFER' },
          );
        }

        // Sole remaining owner leaving archives/soft-deletes the channel to prevent an orphan.
        await tx.channelMember.deleteMany({
          where: {
            channelId: membership.channelId,
            userId,
          },
        });
        await tx.channel.update({
          where: { id: membership.channelId },
          data: { deletedAt: new Date() },
        });
        return;
      }

      await tx.channelMember.deleteMany({
        where: {
          channelId: membership.channelId,
          userId,
        },
      });
    });

    this.membershipEvents.memberRemoved(membership.channelId, userId);
  }

  async updateMemberRole(
    membership: ChannelMembership,
    targetUserId: string,
    role: 'ADMIN' | 'MEMBER',
  ): Promise<void> {
    const target = await this.prisma.channelMember.findUnique({
      where: {
        channelId_userId: {
          channelId: membership.channelId,
          userId: targetUserId,
        },
      },
      select: { role: true },
    });

    if (!target) {
      throw new NotFoundException('Member not found', {
        errorCode: 'MEMBER_NOT_FOUND',
      });
    }

    if (target.role === ChannelRole.OWNER) {
      throw new ConflictException('Use the transfer endpoint for the owner', {
        errorCode: 'CANNOT_CHANGE_OWNER_ROLE',
      });
    }

    await this.prisma.channelMember.update({
      where: {
        channelId_userId: {
          channelId: membership.channelId,
          userId: targetUserId,
        },
      },
      data: { role: ChannelRole[role] },
    });
  }

  async transferOwnership(
    actorId: string,
    membership: ChannelMembership,
    targetUserId: string,
  ): Promise<void> {
    if (actorId === targetUserId) {
      throw new BadRequestException('You already own this channel', {
        errorCode: 'ALREADY_OWNER',
      });
    }

    await this.prisma.$transaction(async (tx) => {
      const target = await tx.channelMember.findUnique({
        where: {
          channelId_userId: {
            channelId: membership.channelId,
            userId: targetUserId,
          },
        },
        select: { userId: true },
      });

      if (!target) {
        throw new NotFoundException('Member not found', {
          errorCode: 'MEMBER_NOT_FOUND',
        });
      }

      // Require userId === actorId on demotion so concurrent transfer requests cannot hijack the new owner.
      // Demote first, then promote: partial unique index channel_members_single_owner_idx is non-deferrable.
      const demoted = await tx.channelMember.updateMany({
        where: {
          channelId: membership.channelId,
          userId: actorId,
          role: ChannelRole.OWNER,
        },
        data: { role: ChannelRole.ADMIN },
      });

      if (demoted.count !== 1) {
        throw new ForbiddenException('Insufficient channel role', {
          errorCode: 'INSUFFICIENT_CHANNEL_ROLE',
        });
      }

      const promoted = await tx.channelMember.updateMany({
        where: {
          channelId: membership.channelId,
          userId: targetUserId,
        },
        data: { role: ChannelRole.OWNER },
      });

      if (promoted.count !== 1) {
        throw new NotFoundException('Member not found', {
          errorCode: 'MEMBER_NOT_FOUND',
        });
      }
    });
  }

  async markRead(
    userId: string,
    channelId: string,
    input: MarkReadInput,
  ): Promise<void> {
    if (input.lastReadMessageId) {
      const message = await this.prisma.message.findFirst({
        where: {
          id: input.lastReadMessageId,
          channelId,
          deletedAt: null,
        },
        select: { id: true },
      });

      if (!message) {
        throw new BadRequestException(
          'Message does not exist in this channel',
          { errorCode: 'MESSAGE_NOT_FOUND_IN_CHANNEL' },
        );
      }
    }

    await this.prisma.channelMember.update({
      where: { channelId_userId: { channelId, userId } },
      data: {
        lastReadAt: new Date(),
        ...(input.lastReadMessageId !== undefined
          ? { lastReadMessageId: input.lastReadMessageId }
          : {}),
      },
    });
  }
}
