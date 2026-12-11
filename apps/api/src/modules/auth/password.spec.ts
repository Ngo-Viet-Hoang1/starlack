import { describe, expect, it } from 'vitest';
import { getDummyHash, hashPassword, verifyPassword } from './password.js';

describe('password', () => {
  it('hashes with argon2id and the configured cost parameters', async () => {
    const hash = await hashPassword('password123');

    expect(hash).toMatch(/^\$argon2id\$/);
    expect(hash).toContain('m=19456,t=2,p=1');
  });

  it('never contains the plaintext', async () => {
    expect(await hashPassword('password123')).not.toContain('password123');
  });

  it('salts: hashing the same password twice gives different hashes', async () => {
    const [first, second] = await Promise.all([
      hashPassword('password123'),
      hashPassword('password123'),
    ]);

    expect(first).not.toBe(second);
  });

  it('verifies the right password and rejects the wrong one', async () => {
    const hash = await hashPassword('password123');

    expect(await verifyPassword(hash, 'password123')).toBe(true);
    expect(await verifyPassword(hash, 'password124')).toBe(false);
    expect(await verifyPassword(hash, 'PASSWORD123')).toBe(false);
    expect(await verifyPassword(hash, '')).toBe(false);
  });

  it('verifies passwords with unicode and surrounding spaces exactly', async () => {
    const password = '  mật khẩu 🔑  ';
    const hash = await hashPassword(password);

    expect(await verifyPassword(hash, password)).toBe(true);
    expect(await verifyPassword(hash, password.trim())).toBe(false);
  });

  it('throws on a corrupt hash instead of silently returning false', async () => {
    await expect(verifyPassword('not-a-hash', 'password123')).rejects.toThrow();
  });

  describe('getDummyHash', () => {
    it('is computed once and reused', async () => {
      const first = getDummyHash();
      const second = getDummyHash();

      expect(second).toBe(first);
      expect(await first).toBe(await second);
    });

    it('is a real argon2id hash with the same cost as real hashes', async () => {
      const dummy = await getDummyHash();

      expect(dummy).toMatch(/^\$argon2id\$/);
      expect(dummy).toContain('m=19456,t=2,p=1');
    });

    it('never matches a normal password', async () => {
      expect(await verifyPassword(await getDummyHash(), 'password123')).toBe(
        false,
      );
    });
  });
});
