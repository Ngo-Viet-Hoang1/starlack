import { ConflictException } from '@nestjs/common';
import { Command, CommandHandler, ICommandHandler } from '@nestjs/cqrs';
import { Prisma } from '../../../generated/prisma/client.js';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { AuthTokenService } from '../auth-token.service.js';
import { RegisterInput } from '../auth.schemas.js';
import { AuthResult } from '../auth.types.js';
import { hashPassword } from '../password.js';

export class RegisterCommand extends Command<AuthResult> {
  constructor(readonly input: RegisterInput) {
    super();
  }
}

@CommandHandler(RegisterCommand)
export class RegisterHandler implements ICommandHandler<RegisterCommand> {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tokens: AuthTokenService,
  ) {}

  async execute({ input }: RegisterCommand): Promise<AuthResult> {
    const existing = await this.prisma.user.findUnique({
      where: { email: input.email },
      select: { id: true },
    });
    if (existing)
      throw new ConflictException('Email already registered', {
        errorCode: 'EMAIL_TAKEN',
      });

    const passwordHash = await hashPassword(input.password);

    try {
      const user = await this.prisma.user.create({
        data: {
          email: input.email,
          passwordHash,
          displayName: input.displayName,
        },
        select: { id: true, email: true, displayName: true },
      });

      return this.tokens.issue(user);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Email already registered', {
          errorCode: 'EMAIL_TAKEN',
        });
      }
      throw error;
    }
  }
}
