import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { expect } from 'vitest';
import type { ChannelDetail } from '../src/modules/channels/channels.types.js';

export interface TestUser {
  id: string;
  email: string;
  displayName: string;
  token: string;
}

interface RegisterResponseBody {
  accessToken: string;
  user: {
    id: string;
    email: string;
    displayName: string;
  };
}

let userSeq = 0;
let channelSeq = 0;

export function bearer(user: Pick<TestUser, 'token'>): {
  Authorization: string;
} {
  return { Authorization: `Bearer ${user.token}` };
}

export async function registerUser(
  app: INestApplication,
  overrides: Partial<{
    email: string;
    password: string;
    displayName: string;
  }> = {},
): Promise<TestUser> {
  const n = ++userSeq;
  const payload = {
    email: `user-${n}@example.com`,
    password: 'password123',
    displayName: `User ${n}`,
    ...overrides,
  };

  const response = await request(app.getHttpServer())
    .post('/auth/register')
    .send(payload);

  expect(response.status).toBe(201);

  const body = response.body as RegisterResponseBody;
  return {
    id: body.user.id,
    email: body.user.email,
    displayName: body.user.displayName,
    token: body.accessToken,
  };
}

export async function createChannel(
  app: INestApplication,
  owner: Pick<TestUser, 'token'>,
  opts: {
    type?: 'PUBLIC' | 'PRIVATE';
    name?: string;
    description?: string;
    memberIds?: string[];
  } = {},
): Promise<ChannelDetail> {
  const n = ++channelSeq;
  const body: Record<string, unknown> = {
    name: opts.name ?? `channel-${n}`,
  };

  if (opts.type !== undefined) {
    body.type = opts.type;
  }
  if (opts.description !== undefined) {
    body.description = opts.description;
  }
  if (opts.memberIds !== undefined) {
    body.memberIds = opts.memberIds;
  }

  const response = await request(app.getHttpServer())
    .post('/channels')
    .set(bearer(owner))
    .send(body);

  expect(response.status).toBe(201);

  return response.body as ChannelDetail;
}

export function expectProblem(
  response: request.Response,
  status: number,
  errorCode: string,
): void {
  expect(response.status).toBe(status);
  expect(response.headers['content-type']).toContain('application/problem+json');
  expect((response.body as { errorCode?: unknown }).errorCode).toBe(errorCode);
}
