import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './app.js';
import { truncateAll } from './db.js';
import { unsignedToken, validLogin, validRegistration } from './factories.js';

interface AuthBody {
  accessToken: string;
  user: { id: string; email: string; displayName: string };
}

describe('auth (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
  });
  beforeEach(async () => {
    await truncateAll(prisma);
  });
  afterAll(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());
  const register = (body: object = validRegistration()) =>
    http().post('/auth/register').send(body);
  const login = (body: object = validLogin()) =>
    http().post('/auth/login').send(body);
  const me = (authorization?: string) => {
    const call = http().get('/auth/me');
    return authorization ? call.set('Authorization', authorization) : call;
  };

  const expectProblem = (
    response: request.Response,
    status: number,
    errorCode: string,
  ) => {
    expect(response.status).toBe(status);
    expect(response.headers['content-type']).toContain(
      'application/problem+json',
    );
    expect(response.body.errorCode).toBe(errorCode);
  };

  // ───────────────────────────── register ─────────────────────────────
  describe('POST /auth/register', () => {
    it('creates the user and returns a token', async () => {
      const response = await register();

      expect(response.status).toBe(201);
      expect(response.body.accessToken).toEqual(expect.any(String));
      expect(response.body.user).toEqual({
        id: expect.any(String),
        email: 'alice@example.com',
        displayName: 'Alice',
      });
    });

    it('normalises the email and display name', async () => {
      const response = await register(
        validRegistration({
          email: '  Alice@Example.COM ',
          displayName: '  Alice ',
        }),
      );

      expect(response.body.user).toMatchObject({
        email: 'alice@example.com',
        displayName: 'Alice',
      });
    });

    it('stores an argon2id hash, never the plaintext', async () => {
      await register();

      const row = await prisma.user.findUniqueOrThrow({
        where: { email: 'alice@example.com' },
      });
      expect(row.passwordHash).toMatch(/^\$argon2id\$/);
      expect(row.passwordHash).not.toContain('password123');
    });

    it('never returns the password hash', async () => {
      const response = await register();

      expect(JSON.stringify(response.body)).not.toMatch(/passwordHash|argon2/);
    });

    it('rejects a duplicate email regardless of casing', async () => {
      await register();

      const response = await register(
        validRegistration({ email: 'ALICE@example.com' }),
      );

      expectProblem(response, 409, 'EMAIL_TAKEN');
    });

    it('lets exactly one of two concurrent registrations win', async () => {
      const results = await Promise.all([register(), register()]);

      expect(results.map((r) => r.status).sort((a, b) => a - b)).toEqual([
        201, 409,
      ]);
      expect(await prisma.user.count()).toBe(1);
    });

    it('points at the invalid field and keeps a stable code', async () => {
      const response = await register(
        validRegistration({ email: 'not-an-email' }),
      );

      expectProblem(response, 400, 'VALIDATION_FAILED');
      expect(response.body.errors).toContainEqual(
        expect.objectContaining({
          pointer: '/email',
          detail: expect.any(String),
          code: expect.any(String),
        }),
      );
    });

    it('reports an unknown key at its own pointer', async () => {
      const response = await register(validRegistration({ isAdmin: true }));

      expect(response.status).toBe(400);
      expect(response.body.errors).toContainEqual(
        expect.objectContaining({
          pointer: '/isAdmin',
          code: 'unrecognized_keys',
        }),
      );
    });

    it.each([
      ['unknown key', { isAdmin: true }],
      ['password 7 chars', { password: '1234567' }],
      ['password 129 chars', { password: 'x'.repeat(129) }],
      ['blank displayName', { displayName: '   ' }],
      ['email 255 chars', { email: `${'a'.repeat(243)}@example.com` }],
    ])('rejects %s', async (_label, override) => {
      const response = await register(validRegistration(override));

      expect(response.status).toBe(400);
      expect(await prisma.user.count()).toBe(0);
    });

    it('rejects an empty body and names the only missing field', async () => {
      expect((await register({})).status).toBe(400);

      const { password: _omit, ...withoutPassword } = validRegistration();
      const response = await register(withoutPassword);

      expect(
        response.body.errors.map((e: { pointer: string }) => e.pointer),
      ).toEqual(['/password']);
    });

    it('returns 400, not 500, for malformed JSON', async () => {
      const response = await http()
        .post('/auth/register')
        .set('Content-Type', 'application/json')
        .send('{"email":');

      expect(response.status).toBe(400);
      expect(response.headers['content-type']).toContain(
        'application/problem+json',
      );
    });
  });

  // ───────────────────────────── login ─────────────────────────────
  describe('POST /auth/login', () => {
    beforeEach(async () => {
      await register();
    });

    it('returns 200 with a token and the public user', async () => {
      const response = await login();

      expect(response.status).toBe(200);
      expect(response.body.accessToken).toEqual(expect.any(String));
      expect(response.body.user).toEqual({
        id: expect.any(String),
        email: 'alice@example.com',
        displayName: 'Alice',
      });
    });

    it('accepts the email in any casing and with surrounding spaces', async () => {
      const response = await login(
        validLogin({ email: '  ALICE@Example.com ' }),
      );

      expect(response.status).toBe(200);
    });

    it('issues a token that works on /auth/me', async () => {
      const { body } = (await login()) as { body: AuthBody };

      const response = await me(`Bearer ${body.accessToken}`);

      expect(response.status).toBe(200);
      expect(response.body.id).toBe(body.user.id);
    });

    it('never returns the password hash', async () => {
      const response = await login();

      expect(JSON.stringify(response.body)).not.toMatch(/passwordHash|argon2/);
    });

    it('rejects a wrong password', async () => {
      const response = await login(validLogin({ password: 'wrong-password' }));

      expectProblem(response, 401, 'INVALID_CREDENTIALS');
    });

    it('treats the password as case-sensitive', async () => {
      const response = await login(validLogin({ password: 'PASSWORD123' }));

      expectProblem(response, 401, 'INVALID_CREDENTIALS');
    });

    it('cannot tell an unknown email from a wrong password', async () => {
      const wrongPassword = await login(
        validLogin({ password: 'wrong-password' }),
      );
      const unknownEmail = await login(
        validLogin({ email: 'ghost@example.com', password: 'wrong-password' }),
      );

      expect(unknownEmail.status).toBe(401);
      expect(unknownEmail.body).toEqual(wrongPassword.body);
    });

    it.each([
      ['empty body', {}],
      ['missing password', { email: 'alice@example.com' }],
      ['missing email', { password: 'password123' }],
      ['empty password', { email: 'alice@example.com', password: '' }],
      ['invalid email', { email: 'nope', password: 'password123' }],
      [
        'unknown key',
        { email: 'alice@example.com', password: 'password123', remember: true },
      ],
    ])('rejects %s with a validation problem', async (_label, body) => {
      const response = await login(body);

      expectProblem(response, 400, 'VALIDATION_FAILED');
      expect(response.body.errors.length).toBeGreaterThan(0);
    });

    it('returns 400, not 500, for malformed JSON', async () => {
      const response = await http()
        .post('/auth/login')
        .set('Content-Type', 'application/json')
        .send('{"email":');

      expect(response.status).toBe(400);
    });
  });

  // ───────────────────────────── me ─────────────────────────────
  describe('GET /auth/me', () => {
    const foreignJwt = new JwtService({ secret: 'x'.repeat(32) });
    const payload = { sub: 'user-1', email: 'a@b.co' };

    it('returns the authenticated user', async () => {
      const { body } = (await register()) as { body: AuthBody };

      const response = await me(`Bearer ${body.accessToken}`);

      expect(response.status).toBe(200);
      expect(response.body).toEqual(body.user);
    });

    it('accepts a lowercase scheme', async () => {
      const { body } = (await register()) as { body: AuthBody };

      const response = await me(`bearer ${body.accessToken}`);

      expect(response.status).toBe(200);
    });

    it.each([
      ['no header', undefined, 'MISSING_TOKEN'],
      ['wrong scheme', 'Basic abc', 'MISSING_TOKEN'],
      ['scheme without token', 'Bearer', 'MISSING_TOKEN'],
      ['garbage token', 'Bearer abc', 'INVALID_TOKEN'],
      [
        'token signed with another secret',
        `Bearer ${foreignJwt.sign(payload)}`,
        'INVALID_TOKEN',
      ],
      [
        'unsigned token (alg: none)',
        `Bearer ${unsignedToken(payload)}`,
        'INVALID_TOKEN',
      ],
    ])('rejects %s', async (_label, authorization, errorCode) => {
      const response = await me(authorization);

      expectProblem(response, 401, errorCode);
    });

    it('rejects an expired token with TOKEN_EXPIRED', async () => {
      const { body } = (await register()) as { body: AuthBody };
      const expired = app
        .get(JwtService)
        .sign(
          { sub: body.user.id, email: body.user.email },
          { expiresIn: '-1s' },
        );

      const response = await me(`Bearer ${expired}`);

      expectProblem(response, 401, 'TOKEN_EXPIRED');
    });

    it('rejects a validly signed token that has no subject', async () => {
      const token = app.get(JwtService).sign({ email: 'alice@example.com' });

      const response = await me(`Bearer ${token}`);

      expectProblem(response, 401, 'INVALID_TOKEN');
    });

    it('answers 401, not 404, when the token is valid but the user was deleted', async () => {
      const { body } = (await register()) as { body: AuthBody };
      await prisma.user.delete({ where: { id: body.user.id } });

      const response = await me(`Bearer ${body.accessToken}`);

      expectProblem(response, 401, 'INVALID_TOKEN');
    });
  });
});
