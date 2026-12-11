import { Injectable } from '@nestjs/common';
import { AccessTokenService } from '../access-token/access-token.service.js';
import { AuthResult, PublicUser } from './auth.types.js';

@Injectable()
export class AuthTokenService {
  constructor(private readonly accessTokens: AccessTokenService) {}

  async issue(user: PublicUser): Promise<AuthResult> {
    const accessToken = await this.accessTokens.sign({
      id: user.id,
      email: user.email,
    });

    return {
      accessToken,
      user: { id: user.id, email: user.email, displayName: user.displayName },
    };
  }
}
