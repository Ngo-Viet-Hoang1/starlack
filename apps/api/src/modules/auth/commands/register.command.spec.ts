import { ConflictException } from '@nestjs/common';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '../../../generated/prisma/client.js';
import type { PrismaService } from '../../../prisma/prisma.service.js';
import type { AuthTokenService } from '../auth-token.service.js';
import * as password from '../password.js';
import { RegisterCommand, RegisterHandler } from './register.command.js';

vi.mock('../password.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../password.js')>();
  return { ...actual, hashPassword: vi.fn(actual.hashPassword) };
});

describe('RegisterHandler', () => {
  const prisma = { user: { findUnique: vi.fn(), create: vi.fn() } };
  const tokens = { issue: vi.fn() };
  const handler = new RegisterHandler(
    prisma as unknown as PrismaService,
    tokens as unknown as AuthTokenService,
  );

  const input = {
    email: 'alice@example.com',
    password: 'password123',
    displayName: 'Alice',
  };
  const created = {
    id: 'user-1',
    email: input.email,
    displayName: input.displayName,
  };
  const authResult = { accessToken: 'signed', user: created };

  const prismaError = (code: string) =>
    new Prisma.PrismaClientKnownRequestError('boom', {
      code,
      clientVersion: '7.10.1',
      meta: { target: ['email'] },
    });

  async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
    try {
      await promise;
    } catch (error) {
      return error;
    }
    throw new Error('Expected the promise to reject');
  }

  beforeEach(() => {
    vi.clearAllMocks();
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.user.create.mockResolvedValue(created);
    tokens.issue.mockResolvedValue(authResult);
  });

  it('stores an argon2id hash (not the plaintext) and returns the issued token', async () => {
    const result = await handler.execute(new RegisterCommand(input));

    const { data } = prisma.user.create.mock.calls[0]![0] as {
      data: { email: string; passwordHash: string; displayName: string };
    };
    expect(data.email).toBe('alice@example.com');
    expect(data.passwordHash).toMatch(/^\$argon2id\$/);
    expect(data.passwordHash).not.toContain('password123');
    expect(tokens.issue).toHaveBeenCalledWith(created);
    expect(result).toBe(authResult);
  });

  it('rejects an existing email before spending time on argon2', async () => {
    prisma.user.findUnique.mockResolvedValue({ id: 'someone' });

    const error = await rejectionOf(
      handler.execute(new RegisterCommand(input)),
    );

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).errorCode).toBe('EMAIL_TAKEN');
    expect(password.hashPassword).not.toHaveBeenCalled();
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it('turns a unique violation from a race into the same EMAIL_TAKEN conflict', async () => {
    prisma.user.create.mockRejectedValue(prismaError('P2002'));

    const error = await rejectionOf(
      handler.execute(new RegisterCommand(input)),
    );

    expect(error).toBeInstanceOf(ConflictException);
    expect((error as ConflictException).errorCode).toBe('EMAIL_TAKEN');
    expect(tokens.issue).not.toHaveBeenCalled();
  });

  it.each([
    ['a plain error', () => new Error('db down')],
    ['another Prisma error code', () => prismaError('P2003')],
  ])('rethrows %s untouched', async (_label, makeError) => {
    const failure = makeError();
    prisma.user.create.mockRejectedValue(failure);

    expect(await rejectionOf(handler.execute(new RegisterCommand(input)))).toBe(
      failure,
    );
  });
});
