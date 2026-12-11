import { UnauthorizedException } from '@nestjs/common';
import { IQueryHandler, Query, QueryHandler } from '@nestjs/cqrs';
import { PrismaService } from '../../../prisma/prisma.service.js';
import { PublicUser } from '../auth.types.js';

export class MeQuery extends Query<PublicUser> {
  constructor(readonly userId: string) {
    super();
  }
}

@QueryHandler(MeQuery)
export class MeHandler implements IQueryHandler<MeQuery> {
  constructor(private readonly prisma: PrismaService) {}

  async execute({ userId }: MeQuery): Promise<PublicUser> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, displayName: true },
    });

    if (!user) {
      throw new UnauthorizedException('Invalid token', {
        errorCode: 'INVALID_TOKEN',
      });
    }

    return user;
  }
}
