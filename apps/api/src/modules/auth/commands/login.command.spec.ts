import { UnauthorizedException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { AuthTokenService } from '../auth-token.service.js';
import * as password from '../password.js';
import { LoginCommand, LoginHandler } from './login.command.js';

vi.mock('../password.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../password.js')>();
  return { ...actual, verifyPassword: vi.fn(actual.verifyPassword) };
});

describe('LoginHandler', () => {
  const prisma = { user: { findUnique: vi.fn() } };
  const tokens = { issue: vi.fn() };
  let handler: LoginHandler;

  beforeEach(async () => {
    vi.clearAllMocks();
    const moduleRef = await Test.createTestingModule({
      providers: [
        LoginHandler,
        { provide: PrismaService, useValue: prisma },
        { provide: AuthTokenService, useValue: tokens },
      ],
    }).compile();
    handler = moduleRef.get(LoginHandler);
  });

  it('still verifies a hash when the email is unknown (no timing oracle)', async () => {
    prisma.user.findUnique.mockResolvedValue(null);

    await expect(
      handler.execute(
        new LoginCommand({
          email: 'ghost@example.com',
          password: 'password123',
        }),
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);

    expect(password.verifyPassword).toHaveBeenCalledTimes(1);
  });
});
