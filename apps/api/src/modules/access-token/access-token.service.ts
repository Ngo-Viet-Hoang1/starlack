import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';

export interface AuthUser {
  id: string;
  email: string;
}

export class InvalidAccessTokenError extends Error {
  constructor(readonly reason: 'expired' | 'invalid') {
    super(`Access token is ${reason}`);
    this.name = 'InvalidAccessTokenError';
  }
}

@Injectable()
export class AccessTokenService {
  constructor(private readonly jwt: JwtService) {}

  sign(user: AuthUser): Promise<string> {
    return this.jwt.signAsync({ sub: user.id, email: user.email });
  }

  async verify(token: string): Promise<AuthUser> {
    let payload: { sub?: unknown; email?: unknown };

    try {
      payload = await this.jwt.verifyAsync(token, { algorithms: ['HS256'] });
    } catch (error) {
      const expired =
        error instanceof Error && error.name === 'TokenExpiredError';
      throw new InvalidAccessTokenError(expired ? 'expired' : 'invalid');
    }

    if (
      typeof payload.sub !== 'string' ||
      payload.sub.length === 0 ||
      typeof payload.email !== 'string' ||
      payload.email.length === 0
    ) {
      throw new InvalidAccessTokenError('invalid');
    }

    return { id: payload.sub, email: payload.email };
  }
}
