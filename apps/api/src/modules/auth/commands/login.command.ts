import { UnauthorizedException } from '@nestjs/common';
import { Command, CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { AuthTokenService } from '../auth-token.service.js';
import { LoginInput } from '../auth.schemas.js';
import { AuthResult } from '../auth.types.js';
import { getDummyHash, verifyPassword } from '../password.js';

export class LoginCommand extends Command<AuthResult> {
  constructor(readonly input: LoginInput) {
    super();
  }
}

@CommandHandler(LoginCommand)
export class LoginHandler implements ICommandHandler<LoginCommand> {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: AuthTokenService,
  ) {}

  async execute({ input }: LoginCommand): Promise<AuthResult> {
    const user = await this.prisma.user.findUnique({
      where: { email: input.email },
      select: { id: true, email: true, displayName: true, passwordHash: true },
    });

    const valid = await verifyPassword(
      user?.passwordHash ?? (await getDummyHash()),
      input.password,
    );

    if (!user || !valid) {
      throw new UnauthorizedException('Invalid credentials', {
        errorCode: 'INVALID_CREDENTIALS',
      });
    }

    return this.tokens.issue(user);
  }
}
