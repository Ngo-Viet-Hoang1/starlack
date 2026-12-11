import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  AccessTokenService,
  AuthUser,
  InvalidAccessTokenError,
} from '../../modules/access-token/access-token.service.js';

type AuthedRequest = Request & { user?: AuthUser };

const BEARER = /^Bearer\s+(\S+)$/i;

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly accessTokens: AccessTokenService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthedRequest>();
    const token = BEARER.exec(request.headers.authorization ?? '')?.[1];

    if (!token) {
      throw new UnauthorizedException('Missing or malformed bearer token', {
        errorCode: 'MISSING_TOKEN',
      });
    }

    try {
      request.user = await this.accessTokens.verify(token);
      return true;
    } catch (error) {
      if (error instanceof InvalidAccessTokenError) {
        throw new UnauthorizedException('Invalid or expired token', {
          errorCode:
            error.reason === 'expired' ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN',
        });
      }
      throw error;
    }
  }
}
