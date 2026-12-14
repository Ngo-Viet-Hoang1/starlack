import {
  BadRequestException,
  ExecutionContext,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChannelRole, ChannelType } from '../../generated/prisma/client.js';
import type { AuthUser } from '../access-token/access-token.service.js';
import {
  ChannelAccessService,
  type ChannelMembership,
} from './channel-access.service.js';
import { ChannelMemberGuard } from './channel-member.guard.js';
import { CHANNEL_ROLES_KEY } from './channels.decorators.js';

const CHANNEL_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';

describe('ChannelMemberGuard', () => {
  const requireMembership = vi.fn();
  const getAllAndOverride = vi.fn();
  const guard = new ChannelMemberGuard(
    { requireMembership } as unknown as ChannelAccessService,
    { getAllAndOverride } as unknown as Reflector,
  );

  const handler = () => {};
  class FakeController {}

  type FakeRequest = {
    user: AuthUser;
    params: { channelId?: string };
    channelMembership?: ChannelMembership;
  };

  const contextOf = (request: FakeRequest) =>
    ({
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => handler,
      getClass: () => FakeController,
    }) as unknown as ExecutionContext;

  const membershipOf = (
    role: ChannelRole,
    channelType: ChannelType = 'PUBLIC',
  ): ChannelMembership => ({
    channelId: CHANNEL_ID,
    channelType,
    role,
  });

  const run = (channelId?: string) => {
    const request: FakeRequest = {
      user: {
        id: USER_ID,
        email: 'alice@example.com',
        displayName: 'Alice',
      } as AuthUser,
      params: { channelId },
    };
    return { request, result: guard.canActivate(contextOf(request)) };
  };

  async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
    try {
      await promise;
    } catch (error) {
      return error;
    }
    throw new Error('Expected the promise to reject');
  }

  beforeEach(() => {
    requireMembership.mockReset();
    getAllAndOverride.mockReset();
  });

  it.each([
    ['missing', undefined],
    ['empty string', ''],
    ['malformed UUID', 'not-a-uuid'],
  ])(
    'rejects %s :channelId with INVALID_CHANNEL_ID without calling requireMembership',
    async (_label, channelId) => {
      const error = await rejectionOf(run(channelId).result);

      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).errorCode).toBe(
        'INVALID_CHANNEL_ID',
      );
      expect(requireMembership).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['undefined', undefined],
    ['empty array', []],
  ])(
    'attaches channelMembership and returns true when @ChannelRoles metadata is %s',
    async (_label, metadata) => {
      const membership = membershipOf('MEMBER');
      requireMembership.mockResolvedValue(membership);
      getAllAndOverride.mockReturnValue(metadata);

      const { request, result } = run(CHANNEL_ID);

      expect(await result).toBe(true);
      expect(requireMembership).toHaveBeenCalledWith(CHANNEL_ID, USER_ID);
      expect(getAllAndOverride).toHaveBeenCalledWith(CHANNEL_ROLES_KEY, [
        handler,
        FakeController,
      ]);
      expect(request.channelMembership).toBe(membership);
    },
  );

  it.each(['OWNER', 'ADMIN'] as const)(
    'allows %s when @ChannelRoles(OWNER, ADMIN) is set',
    async (role) => {
      const membership = membershipOf(role);
      requireMembership.mockResolvedValue(membership);
      getAllAndOverride.mockReturnValue(['OWNER', 'ADMIN']);

      const { request, result } = run(CHANNEL_ID);

      expect(await result).toBe(true);
      expect(request.channelMembership).toBe(membership);
    },
  );

  it('rejects MEMBER with INSUFFICIENT_CHANNEL_ROLE when @ChannelRoles(OWNER, ADMIN) is set', async () => {
    requireMembership.mockResolvedValue(membershipOf('MEMBER'));
    getAllAndOverride.mockReturnValue(['OWNER', 'ADMIN']);

    const { request, result } = run(CHANNEL_ID);
    const error = await rejectionOf(result);

    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).errorCode).toBe(
      'INSUFFICIENT_CHANNEL_ROLE',
    );
    expect(request.channelMembership).toBeUndefined();
  });

  it('rejects DM channels with DIRECT_CHANNEL_IMMUTABLE when @ChannelRoles is set', async () => {
    requireMembership.mockResolvedValue(membershipOf('MEMBER', 'DM'));
    getAllAndOverride.mockReturnValue(['OWNER', 'ADMIN']);

    const { request, result } = run(CHANNEL_ID);
    const error = await rejectionOf(result);

    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as BadRequestException).errorCode).toBe(
      'DIRECT_CHANNEL_IMMUTABLE',
    );
    expect(request.channelMembership).toBeUndefined();
  });

  it('allows DM channels when @ChannelRoles is not set', async () => {
    const membership = membershipOf('MEMBER', 'DM');
    requireMembership.mockResolvedValue(membership);
    getAllAndOverride.mockReturnValue(undefined);

    const { request, result } = run(CHANNEL_ID);

    expect(await result).toBe(true);
    expect(request.channelMembership).toBe(membership);
  });

  it('propagates requireMembership rejection untouched', async () => {
    const forbidden = new ForbiddenException(
      'You are not a member of this channel',
      { errorCode: 'NOT_A_CHANNEL_MEMBER' },
    );
    requireMembership.mockRejectedValue(forbidden);

    const { request, result } = run(CHANNEL_ID);
    const error = await rejectionOf(result);

    expect(error).toBe(forbidden);
    expect((error as ForbiddenException).errorCode).toBe(
      'NOT_A_CHANNEL_MEMBER',
    );
    expect(getAllAndOverride).not.toHaveBeenCalled();
    expect(request.channelMembership).toBeUndefined();
  });
});
