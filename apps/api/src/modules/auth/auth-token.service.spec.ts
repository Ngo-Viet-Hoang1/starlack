import { JwtService } from '@nestjs/jwt';
import { describe, expect, it } from 'vitest';
import { AccessTokenService } from '../access-token/access-token.service.js';
import { AuthTokenService } from './auth-token.service.js';

const jwt = new JwtService({
  secret: 'unit-test-secret-with-at-least-32-chars',
  signOptions: { algorithm: 'HS256', expiresIn: '15m' },
});
const accessTokens = new AccessTokenService(jwt);
const service = new AuthTokenService(accessTokens);

const user = { id: 'user-1', email: 'alice@example.com', displayName: 'Alice' };

describe('AuthTokenService', () => {
  it('returns a token that verifies back to the same user', async () => {
    const result = await service.issue(user);

    expect(await accessTokens.verify(result.accessToken)).toEqual({
      id: 'user-1',
      email: 'alice@example.com',
    });
  });

  it('returns the public user unchanged', async () => {
    expect((await service.issue(user)).user).toEqual(user);
  });

  it('never leaks extra fields such as the password hash', async () => {
    const row = { ...user, passwordHash: '$argon2id$secret' };

    const result = await service.issue(row);

    expect(Object.keys(result.user).sort()).toEqual([
      'displayName',
      'email',
      'id',
    ]);
    expect(JSON.stringify(result)).not.toContain('argon2');
  });

  it('does not put the display name or hash into the token', async () => {
    const { accessToken } = await service.issue({
      ...user,
      passwordHash: 'x',
    } as typeof user);
    const payload = jwt.decode<Record<string, unknown>>(accessToken);

    expect(Object.keys(payload).sort()).toEqual(['email', 'exp', 'iat', 'sub']);
  });
});
