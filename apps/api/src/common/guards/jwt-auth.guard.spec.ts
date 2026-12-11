import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AccessTokenService,
  InvalidAccessTokenError,
} from '../../modules/access-token/access-token.service.js';
import { JwtAuthGuard } from './jwt-auth.guard.js';

describe('JwtAuthGuard', () => {
  const verify = vi.fn();
  const guard = new JwtAuthGuard({ verify } as unknown as AccessTokenService);

  type FakeRequest = { headers: { authorization?: string }; user?: unknown };

  const contextOf = (request: FakeRequest) =>
    ({
      switchToHttp: () => ({ getRequest: () => request }),
    }) as unknown as ExecutionContext;

  const run = (authorization?: string) => {
    const request: FakeRequest = { headers: { authorization } };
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
    verify.mockReset();
  });

  it('accepts a valid token and exposes the user on the request', async () => {
    verify.mockResolvedValue({ id: 'user-1', email: 'alice@example.com' });

    const { request, result } = run('Bearer token-1');

    expect(await result).toBe(true);
    expect(verify).toHaveBeenCalledWith('token-1');
    expect(request.user).toEqual({ id: 'user-1', email: 'alice@example.com' });
  });

  it.each(['Bearer token-1', 'bearer token-1', 'BEARER   token-1'])(
    'accepts the header %j (scheme is case-insensitive)',
    async (header) => {
      verify.mockResolvedValue({ id: 'u', email: 'a@b.co' });

      expect(await run(header).result).toBe(true);
      expect(verify).toHaveBeenCalledWith('token-1');
    },
  );

  it.each([
    ['no header', undefined],
    ['empty header', ''],
    ['wrong scheme', 'Basic abc'],
    ['unknown scheme', 'Token abc'],
    ['scheme only', 'Bearer'],
    ['scheme and blank', 'Bearer '],
    ['token with a space', 'Bearer a b'],
  ])(
    'rejects %s with MISSING_TOKEN without verifying',
    async (_label, header) => {
      const error = await rejectionOf(run(header).result);

      expect(error).toBeInstanceOf(UnauthorizedException);
      expect((error as UnauthorizedException).errorCode).toBe('MISSING_TOKEN');
      expect(verify).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['invalid', 'INVALID_TOKEN'],
    ['expired', 'TOKEN_EXPIRED'],
  ] as const)('maps a %s token to %s', async (reason, errorCode) => {
    verify.mockRejectedValue(new InvalidAccessTokenError(reason));

    const error = await rejectionOf(run('Bearer abc').result);

    expect(error).toBeInstanceOf(UnauthorizedException);
    expect((error as UnauthorizedException).errorCode).toBe(errorCode);
  });

  it('does not disguise an unexpected failure as a 401', async () => {
    const boom = new Error('boom');
    verify.mockRejectedValue(boom);

    expect(await rejectionOf(run('Bearer abc').result)).toBe(boom);
  });
});
