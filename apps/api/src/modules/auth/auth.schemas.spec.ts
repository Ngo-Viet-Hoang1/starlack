import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { loginSchema, registerSchema } from './auth.schemas.js';

const valid = {
  email: 'alice@example.com',
  password: 'password123',
  displayName: 'Alice',
};

function failedPaths(schema: z.ZodType, input: unknown): string[] | null {
  const result = schema.safeParse(input);
  return result.success
    ? null
    : result.error.issues.map((i) => i.path.join('.'));
}

describe('registerSchema', () => {
  it('accepts a valid payload', () => {
    expect(registerSchema.parse(valid)).toEqual(valid);
  });

  it('normalises email and display name before validating', () => {
    const parsed = registerSchema.parse({
      ...valid,
      email: '  Alice@Example.COM ',
      displayName: '  Alice  ',
    });

    expect(parsed).toEqual(valid);
  });

  describe('email', () => {
    it.each([
      ['254 chars', `${'a'.repeat(242)}@example.com`, true],
      ['255 chars', `${'a'.repeat(243)}@example.com`, false],
      ['no @', 'alice.example.com', false],
      ['no domain', 'alice@', false],
      ['empty', '', false],
      ['only spaces', '   ', false],
    ])('%s', (_label, email, ok) => {
      expect(registerSchema.safeParse({ ...valid, email }).success).toBe(ok);
    });
  });

  describe('password', () => {
    it.each([
      [7, false],
      [8, true],
      [128, true],
      [129, false],
    ])('length %i -> accepted: %s', (length, ok) => {
      const result = registerSchema.safeParse({
        ...valid,
        password: 'x'.repeat(length),
      });

      expect(result.success).toBe(ok);
    });

    it('does not trim: 8 spaces is a legal password and is kept as is', () => {
      const parsed = registerSchema.parse({
        ...valid,
        password: ' '.repeat(8),
      });

      expect(parsed.password).toBe(' '.repeat(8));
    });
  });

  describe('displayName', () => {
    it.each([
      ['empty', '', false],
      ['only spaces', '   ', false],
      ['50 chars', 'x'.repeat(50), true],
      ['51 chars', 'x'.repeat(51), false],
    ])('%s', (_label, displayName, ok) => {
      expect(registerSchema.safeParse({ ...valid, displayName }).success).toBe(
        ok,
      );
    });
  });

  it('rejects unknown keys', () => {
    expect(registerSchema.safeParse({ ...valid, isAdmin: true }).success).toBe(
      false,
    );
  });

  it.each(['email', 'password', 'displayName'])('requires %s', (field) => {
    const { [field]: _omitted, ...rest } = valid as Record<string, string>;

    expect(failedPaths(registerSchema, rest)).toEqual([field]);
  });

  it.each([
    ['numeric password', { password: 12345678 }],
    ['null email', { email: null }],
    ['array displayName', { displayName: ['Alice'] }],
  ])('rejects wrong types: %s', (_label, override) => {
    expect(registerSchema.safeParse({ ...valid, ...override }).success).toBe(
      false,
    );
  });

  it('rejects a non-object body', () => {
    expect(registerSchema.safeParse(null).success).toBe(false);
    expect(registerSchema.safeParse('x').success).toBe(false);
  });
});

describe('loginSchema', () => {
  const credentials = { email: 'alice@example.com', password: 'password123' };

  it('normalises the email', () => {
    expect(
      loginSchema.parse({ ...credentials, email: ' ALICE@Example.com ' }),
    ).toEqual(credentials);
  });

  it('does not enforce the registration password policy', () => {
    expect(
      loginSchema.safeParse({ ...credentials, password: 'a' }).success,
    ).toBe(true);
  });

  it('does not trim the password', () => {
    expect(
      loginSchema.parse({ ...credentials, password: ' secret ' }).password,
    ).toBe(' secret ');
  });

  it.each([
    ['empty password', { password: '' }],
    ['129-char password', { password: 'x'.repeat(129) }],
    ['unknown key', { remember: true }],
    ['invalid email', { email: 'nope' }],
  ])('rejects %s', (_label, override) => {
    expect(loginSchema.safeParse({ ...credentials, ...override }).success).toBe(
      false,
    );
  });

  it('requires both fields', () => {
    expect(failedPaths(loginSchema, {})?.sort()).toEqual(['email', 'password']);
  });
});
