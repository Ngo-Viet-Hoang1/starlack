import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { z } from 'zod';
import { ChannelType, type ChannelRole } from '../../generated/prisma/client.js';
import type { AuthUser } from '../access-token/access-token.service.js';
import {
  ChannelAccessService,
  type ChannelMembership,
} from './channel-access.service.js';
import { CHANNEL_ROLES_KEY } from './channels.decorators.js';

type ChannelRequest = {
  user: AuthUser;
  params: { channelId?: string };
  channelMembership?: ChannelMembership;
};

const uuid = z.uuid();

@Injectable()
export class ChannelMemberGuard implements CanActivate {
  constructor(
    private readonly access: ChannelAccessService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<ChannelRequest>();
    const channelId = request.params.channelId;

    // Guards run before pipes, so validate UUID here to prevent Prisma P2023 errors.
    if (!channelId || !uuid.safeParse(channelId).success) {
      throw new BadRequestException('Invalid channel id', {
        errorCode: 'INVALID_CHANNEL_ID',
      });
    }

    const membership = await this.access.requireMembership(
      channelId,
      request.user.id,
    );

    const roles = this.reflector.getAllAndOverride<ChannelRole[]>(
      CHANNEL_ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (roles?.length) {
      // DM channels have no role hierarchy and cannot be mutated via channel-management routes.
      if (membership.channelType === ChannelType.DM) {
        throw new BadRequestException('Direct channels cannot be modified', {
          errorCode: 'DIRECT_CHANNEL_IMMUTABLE',
        });
      }

      if (!roles.includes(membership.role)) {
        throw new ForbiddenException('Insufficient channel role', {
          errorCode: 'INSUFFICIENT_CHANNEL_ROLE',
        });
      }
    }

    request.channelMembership = membership;
    return true;
  }
}
