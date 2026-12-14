import {
  createParamDecorator,
  ExecutionContext,
  ForbiddenException,
  SetMetadata,
} from '@nestjs/common';
import type { ChannelRole } from '../../generated/prisma/client.js';
import type { ChannelMembership } from './channel-access.service.js';

export const CHANNEL_ROLES_KEY = 'channel-roles';

export const ChannelRoles = (...roles: ChannelRole[]) =>
  SetMetadata(CHANNEL_ROLES_KEY, roles);

export const CurrentChannelMembership = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): ChannelMembership => {
    const membership = ctx
      .switchToHttp()
      .getRequest<{ channelMembership?: ChannelMembership }>().channelMembership;

    if (!membership) {
      throw new ForbiddenException('You are not a member of this channel', {
        errorCode: 'NOT_A_CHANNEL_MEMBER',
      });
    }

    return membership;
  },
);
