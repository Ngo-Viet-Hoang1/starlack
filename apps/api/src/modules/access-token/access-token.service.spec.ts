import { JwtService } from '@nestjs/jwt';
import { describe, expect, it } from 'vitest';
import {
  AccessTokenService,
  InvalidAccessTokenError,
} from './access-token.service.js';

const SECRET = 'unit-test-secret-with-at-least-32-chars';
const user = { id: 'user-1', email: 'alice@example.com' };

const jwt = new JwtService({
  secret: SECRET,
  signOptions: { algorithm: 'HS256', expiresIn: '15m' },
});
const service = new AccessTokenService(jwt);

const encode = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Expected the promise to reject');
}

async function expectInvalid(token: string, reason: 'expired' | 'invalid') {
  const error = await rejectionOf(service.verify(token));

  expect(error).toBeInstanceOf(InvalidAccessTokenError);
  expect((error as InvalidAccessTokenError).reason).toBe(reason);
}

describe('AccessTokenService', () => {
  it('round-trips a user through sign and verify', async () => {
    const token = await service.sign(user);

    expect(await service.verify(token)).toEqual(user);
  });

  it('reports an expired token as expired', async () => {
    await expectInvalid(
      jwt.sign({ sub: user.id, email: user.email }, { expiresIn: '-1s' }),
      'expired',
    );
  });

  it.each([
    ['empty string', ''],
    ['garbage', 'abc'],
    ['three garbage segments', 'a.b.c'],
  ])('rejects %s', async (_label, token) => {
    await expectInvalid(token, 'invalid');
  });

  it('rejects a token signed with another secret', async () => {
    const foreign = new JwtService({ secret: 'x'.repeat(32) });

    await expectInvalid(
      foreign.sign({ sub: user.id, email: user.email }),
      'invalid',
    );
  });

  it('rejects an unsigned token (alg: none)', async () => {
    const unsigned = `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ sub: user.id, email: user.email })}.`;

    await expectInvalid(unsigned, 'invalid');
  });

  it('rejects a token signed with another algorithm even with the right secret', async () => {
    const hs512 = jwt.sign(
      { sub: user.id, email: user.email },
      { algorithm: 'HS512' },
    );

    await expectInvalid(hs512, 'invalid');
  });

  it.each([
    ['missing sub', { email: user.email }],
    ['missing email', { sub: user.id }],
    ['empty sub', { sub: '', email: user.email }],
    ['empty email', { sub: user.id, email: '' }],
    ['numeric sub', { sub: 123, email: user.email }],
    ['numeric email', { sub: user.id, email: 123 }],
  ])('rejects a validly signed token with %s', async (_label, payload) => {
    await expectInvalid(jwt.sign(payload), 'invalid');
  });
});
