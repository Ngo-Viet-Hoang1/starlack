import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ChannelRole,
  ChannelType,
  Prisma,
} from '../../generated/prisma/client.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { ChannelMembership } from './channel-access.service.js';
import {
  CHANNEL_MEMBERSHIP_EVENTS,
  type ChannelMembershipEvents,
} from './channel-membership.events.js';
import type {
  CreateChannelInput,
  UpdateChannelInput,
} from './channels.schemas.js';
import type {
  ChannelDetail,
  ChannelMemberDto,
  ChannelSummary,
  ChannelUser,
} from './channels.types.js';

@Injectable()
export class ChannelsService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CHANNEL_MEMBERSHIP_EVENTS)
    private readonly membershipEvents: ChannelMembershipEvents,
  ) {}

  async createChannel(
    creatorId: string,
    input: CreateChannelInput,
  ): Promise<ChannelDetail> {
    const memberIds = [...new Set(input.memberIds)].filter(
      (id) => id !== creatorId,
    );

    if (memberIds.length > 0) {
      const users = await this.prisma.user.findMany({
        where: { id: { in: memberIds } },
        select: { id: true },
      });

      if (users.length !== memberIds.length) {
        throw new BadRequestException('One or more members do not exist', {
          errorCode: 'UNKNOWN_MEMBER',
        });
      }
    }

    const channel = await this.prisma.$transaction(async (tx) => {
      const created = await tx.channel.create({
        data: {
          type: ChannelType[input.type],
          name: input.name,
          description: input.description ?? null,
          createdById: creatorId,
        },
      });

      await tx.channelMember.createMany({
        data: [
          { channelId: created.id, userId: creatorId, role: ChannelRole.OWNER },
          ...memberIds.map((userId) => ({
            channelId: created.id,
            userId,
            role: ChannelRole.MEMBER,
          })),
        ],
      });

      return created;
    });

    this.membershipEvents.membersAdded(channel.id, [creatorId, ...memberIds]);

    return this.getDetail(creatorId, channel.id);
  }

  async getOrCreateDirect(
    userId: string,
    targetUserId: string,
  ): Promise<ChannelDetail> {
    if (userId === targetUserId) {
      throw new BadRequestException(
        'Cannot create a direct channel with yourself',
        { errorCode: 'CANNOT_DM_SELF' },
      );
    }

    const target = await this.prisma.user.findUnique({
      where: { id: targetUserId },
      select: { id: true },
    });

    if (!target) {
      throw new NotFoundException('User not found', {
        errorCode: 'USER_NOT_FOUND',
      });
    }

    // Sort participant UUIDs so either user produces the identical canonical dmKey.
    const dmKey = [userId, targetUserId].sort().join(':');

    const existing = await this.prisma.channel.findUnique({
      where: { dmKey },
      select: { id: true },
    });

    if (existing) {
      return this.getDetail(userId, existing.id);
    }

    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const channel = await tx.channel.create({
          data: {
            type: ChannelType.DM,
            dmKey,
            createdById: userId,
          },
        });

        await tx.channelMember.createMany({
          data: [
            { channelId: channel.id, userId, role: ChannelRole.MEMBER },
            {
              channelId: channel.id,
              userId: targetUserId,
              role: ChannelRole.MEMBER,
            },
          ],
        });

        return channel;
      });

      this.membershipEvents.membersAdded(created.id, [userId, targetUserId]);

      return this.getDetail(userId, created.id);
    } catch (error) {
      // Prisma 7 driver adapters may omit meta.target, so query by dmKey directly on P2002.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const raced = await this.prisma.channel.findUnique({
          where: { dmKey },
          select: { id: true },
        });
        if (raced) {
          return this.getDetail(userId, raced.id);
        }
      }
      throw error;
    }
  }

  async listForUser(userId: string): Promise<ChannelSummary[]> {
    const channels = await this.prisma.channel.findMany({
      where: { deletedAt: null, members: { some: { userId } } },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: 100,
      select: {
        id: true,
        type: true,
        name: true,
        createdAt: true,
        updatedAt: true,
        members: {
          where: { userId },
          select: {
            lastReadAt: true,
            lastReadMessageId: true,
          },
        },
        _count: { select: { members: true } },
        messages: {
          where: { deletedAt: null },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 1,
          select: {
            id: true,
            content: true,
            createdAt: true,
            sender: { select: { id: true, displayName: true } },
          },
        },
      },
    });

    const dmIds = channels
      .filter((channel) => channel.type === ChannelType.DM)
      .map((channel) => channel.id);

    const others =
      dmIds.length > 0
        ? await this.prisma.channelMember.findMany({
            where: {
              channelId: { in: dmIds },
              userId: { not: userId },
            },
            select: {
              channelId: true,
              user: { select: { id: true, displayName: true } },
            },
          })
        : [];

    const otherByChannel = new Map<string, ChannelUser>(
      others.map((member) => [member.channelId, member.user]),
    );

    return channels.map((channel) => {
      const mine = channel.members[0];
      const last = channel.messages[0];

      return {
        id: channel.id,
        type: channel.type,
        name: channel.name,
        memberCount: channel._count.members,
        lastReadAt: mine?.lastReadAt?.toISOString() ?? null,
        lastReadMessageId: mine?.lastReadMessageId ?? null,
        lastMessage: last
          ? {
              id: last.id,
              content: last.content,
              createdAt: last.createdAt.toISOString(),
              sender: last.sender,
            }
          : null,
        otherUser:
          channel.type === ChannelType.DM
            ? (otherByChannel.get(channel.id) ?? null)
            : null,
        createdAt: channel.createdAt.toISOString(),
        updatedAt: channel.updatedAt.toISOString(),
      };
    });
  }

  async getDetail(userId: string, channelId: string): Promise<ChannelDetail> {
    const channel = await this.prisma.channel.findFirst({
      where: { id: channelId, deletedAt: null },
      select: {
        id: true,
        type: true,
        name: true,
        description: true,
        createdById: true,
        createdAt: true,
        updatedAt: true,
        members: {
          orderBy: { joinedAt: 'asc' },
          select: {
            role: true,
            joinedAt: true,
            user: { select: { id: true, displayName: true } },
          },
        },
      },
    });

    if (!channel) {
      throw new ForbiddenException('You are not a member of this channel', {
        errorCode: 'NOT_A_CHANNEL_MEMBER',
      });
    }

    const me = channel.members.find((member) => member.user.id === userId);
    if (!me) {
      throw new ForbiddenException('You are not a member of this channel', {
        errorCode: 'NOT_A_CHANNEL_MEMBER',
      });
    }

    const members: ChannelMemberDto[] = channel.members.map((member) => ({
      ...member.user,
      role: member.role,
      joinedAt: member.joinedAt.toISOString(),
    }));

    const otherUser =
      channel.type === ChannelType.DM
        ? (members.find((member) => member.id !== userId) ?? null)
        : null;

    return {
      id: channel.id,
      type: channel.type,
      name: channel.name,
      description: channel.description,
      createdById: channel.createdById,
      myRole: me.role,
      memberCount: members.length,
      members,
      otherUser,
      createdAt: channel.createdAt.toISOString(),
      updatedAt: channel.updatedAt.toISOString(),
    };
  }

  async joinPublic(userId: string, channelId: string): Promise<ChannelDetail> {
    const channel = await this.prisma.channel.findFirst({
      where: { id: channelId, deletedAt: null },
      select: { id: true, type: true },
    });

    if (!channel || channel.type !== ChannelType.PUBLIC) {
      throw new ForbiddenException('Cannot join this channel', {
        errorCode: 'CHANNEL_NOT_JOINABLE',
      });
    }

    await this.prisma.channelMember.createMany({
      data: [{ channelId, userId, role: ChannelRole.MEMBER }],
      skipDuplicates: true,
    });

    this.membershipEvents.membersAdded(channelId, [userId]);

    return this.getDetail(userId, channelId);
  }

  async update(
    actorId: string,
    membership: ChannelMembership,
    input: UpdateChannelInput,
  ): Promise<ChannelDetail> {
    await this.prisma.channel.update({
      where: { id: membership.channelId },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.description !== undefined
          ? { description: input.description }
          : {}),
      },
    });

    return this.getDetail(actorId, membership.channelId);
  }

  async softDelete(membership: ChannelMembership): Promise<void> {
    await this.prisma.channel.update({
      where: { id: membership.channelId },
      data: { deletedAt: new Date() },
    });

    this.membershipEvents.channelDeleted(membership.channelId);
  }
}
