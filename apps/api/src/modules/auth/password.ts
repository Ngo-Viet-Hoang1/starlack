import * as argon2 from 'argon2';

const OPTIONS: argon2.HashOptions = {
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} satisfies Parameters<typeof argon2.hash>[1];

let dummyHash: Promise<string> | undefined;

export function getDummyHash(): Promise<string> {
  dummyHash ??= argon2
    .hash('not-a-real-password', OPTIONS)
    .catch((error: unknown) => {
      dummyHash = undefined;
      throw error;
    });
  return dummyHash;
}

export const hashPassword = (password: string): Promise<string> =>
  argon2.hash(password, OPTIONS);

export const verifyPassword = (
  hash: string,
  password: string,
): Promise<boolean> => argon2.verify(hash, password);
