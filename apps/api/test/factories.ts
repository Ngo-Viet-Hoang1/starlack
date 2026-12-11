export function validRegistration(overrides: Record<string, unknown> = {}) {
  return {
    email: 'alice@example.com',
    password: 'password123',
    displayName: 'Alice',
    ...overrides,
  };
}

export function validLogin(overrides: Record<string, unknown> = {}) {
  const { email, password } = validRegistration();
  return { email, password, ...overrides };
}

export function unsignedToken(payload: object): string {
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');

  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode(payload)}.`;
}
