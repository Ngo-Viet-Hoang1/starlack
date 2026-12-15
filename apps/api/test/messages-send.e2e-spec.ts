import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  MESSAGE_EVENTS_PUBLISHER,
  MessageEventsPublisher,
} from '../src/modules/messages/message-events.publisher.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './app.js';
import {
  bearer,
  createChannel,
  expectProblem,
  registerUser,
} from './chat-helpers.js';
import { truncateAll } from './db.js';

describe('messages send (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let publisher: MessageEventsPublisher;
  let publishSpy: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    publisher = app.get<MessageEventsPublisher>(MESSAGE_EVENTS_PUBLISHER);
  });

  beforeEach(async () => {
    await truncateAll(prisma);
    publishSpy = vi.spyOn(publisher, 'publishMessageCreated');
  });

  afterEach(async () => {
    publishSpy.mockRestore();
  });

  afterAll(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  describe('Auth & BOLA', () => {
    it('rejects unauthenticated request with 401 MISSING_TOKEN', async () => {
      const alice = await registerUser(app);
      const channel = await createChannel(app, alice);
      expectProblem(
        await http()
          .post(`/channels/${channel.id}/messages`)
          .send({ content: 'hi' }),
        401,
        'MISSING_TOKEN',
      );
    });

    it('rejects non-member with 403 NOT_A_CHANNEL_MEMBER', async () => {
      const owner = await registerUser(app);
      const stranger = await registerUser(app);
      const channel = await createChannel(app, owner);
      expectProblem(
        await http()
          .post(`/channels/${channel.id}/messages`)
          .set(bearer(stranger))
          .send({ content: 'hi' }),
        403,
        'NOT_A_CHANNEL_MEMBER',
      );
    });

    it('rejects malformed channelId with 400 INVALID_CHANNEL_ID', async () => {
      const alice = await registerUser(app);
      expectProblem(
        await http()
          .post('/channels/not-a-uuid/messages')
          .set(bearer(alice))
          .send({ content: 'hi' }),
        400,
        'INVALID_CHANNEL_ID',
      );
    });

    it('allows a DM member to send a message with 201', async () => {
      const alice = await registerUser(app, { displayName: 'Alice' });
      const bob = await registerUser(app, { displayName: 'Bob' });
      const dmRes = await http()
        .post('/channels/dm')
        .set(bearer(alice))
        .send({ userId: bob.id });
      expect(dmRes.status).toBe(200);
      const channel = dmRes.body as { id: string };
      const res = await http()
        .post(`/channels/${channel.id}/messages`)
        .set(bearer(bob))
        .send({ content: 'hello from bob' });
      expect(res.status).toBe(201);
    });
  });
  describe('POST /channels/:channelId/messages', () => {
    it('happy path: 201, updates channel.updatedAt and sender lastRead*', async () => {
      const alice = await registerUser(app, { displayName: 'Alice' });
      const channel = await createChannel(app, alice);

      const beforeRes = await prisma.channel.findUnique({
        where: { id: channel.id },
        select: { updatedAt: true },
      });
      const res = await http()
        .post(`/channels/${channel.id}/messages`)
        .set(bearer(alice))
        .send({ content: 'hello world' });
      expect(res.status).toBe(201);

      const body = res.body as {
        id: string;
        channelId: string;
        sender: { id: string; displayName: string };
        content: string;
        clientMessageId: string | null;
        parentMessageId: string | null;
        createdAt: string;
        editedAt: string | null;
      };
      expect(body.channelId).toBe(channel.id);
      expect(body.sender).toEqual({ id: alice.id, displayName: 'Alice' });
      expect(body.content).toBe('hello world');
      expect(body.clientMessageId).toBe(null);
      expect(body.parentMessageId).toBe(null);
      expect(typeof body.createdAt).toBe('string');
      expect(body.editedAt).toBe(null);

      const afterRes = await prisma.channel.findUnique({
        where: { id: channel.id },
        select: { updatedAt: true },
      });
      expect(afterRes!.updatedAt.getTime()).toBeGreaterThanOrEqual(
        beforeRes!.updatedAt.getTime(),
      );

      const member = await prisma.channelMember.findUnique({
        where: {
          channelId_userId: { channelId: channel.id, userId: alice.id },
        },
      });
      expect(member?.lastReadMessageId).toBe(body.id);
      expect(member?.lastReadAt).not.toBeNull();
    });

    it('rejects blank content with 400 VALIDATION_FAILED', async () => {
      const alice = await registerUser(app);
      const channel = await createChannel(app, alice);
      expectProblem(
        await http()
          .post(`/channels/${channel.id}/messages`)
          .set(bearer(alice))
          .send({ content: '   ' }),
        400,
        'VALIDATION_FAILED',
      );
    });

    it('rejects unknown body field with 400 VALIDATION_FAILED', async () => {
      const alice = await registerUser(app);
      const channel = await createChannel(app, alice);
      expectProblem(
        await http()
          .post(`/channels/${channel.id}/messages`)
          .set(bearer(alice))
          .send({ content: 'hi', foo: 'bar' }),
        400,
        'VALIDATION_FAILED',
      );
    });

    it('sequential idempotent replay returns 201 then 200 with same id and one DB row', async () => {
      const alice = await registerUser(app);
      const channel = await createChannel(app, alice);
      const payload = { content: 'idem', clientMessageId: 'cm-1' };

      const first = await http()
        .post(`/channels/${channel.id}/messages`)
        .set(bearer(alice))
        .send(payload);
      expect(first.status).toBe(201);

      const second = await http()
        .post(`/channels/${channel.id}/messages`)
        .set(bearer(alice))
        .send(payload);
      expect(second.status).toBe(200);
      expect((second.body as { id: string }).id).toBe(
        (first.body as { id: string }).id,
      );

      const count = await prisma.message.count({
        where: { clientMessageId: 'cm-1', senderId: alice.id },
      });
      expect(count).toBe(1);
    });

    it('concurrent idempotent replay: exactly one 201, four 200, same id, one DB row', async () => {
      const alice = await registerUser(app);
      const channel = await createChannel(app, alice);
      const payload = { content: 'idem', clientMessageId: 'cm-concurrent' };

      const responses = await Promise.all(
        Array.from({ length: 5 }, () =>
          http()
            .post(`/channels/${channel.id}/messages`)
            .set(bearer(alice))
            .send(payload),
        ),
      );
      const statuses = responses.map((r) => r.status);
      expect(statuses.filter((s) => s === 201)).toHaveLength(1);
      expect(statuses.filter((s) => s === 200)).toHaveLength(4);
      const ids = responses.map((r) => (r.body as { id: string }).id);
      expect(new Set(ids).size).toBe(1);

      const count = await prisma.message.count({
        where: { clientMessageId: 'cm-concurrent', senderId: alice.id },
      });
      expect(count).toBe(1);
    });

    it('cross-channel reuse of clientMessageId returns 409 CLIENT_MESSAGE_ID_REUSED', async () => {
      const alice = await registerUser(app);
      const channelA = await createChannel(app, alice);
      const channelB = await createChannel(app, alice);

      await http()
        .post(`/channels/${channelA.id}/messages`)
        .set(bearer(alice))
        .send({ content: 'a', clientMessageId: 'cm-shared' });
      const res = await http()
        .post(`/channels/${channelB.id}/messages`)
        .set(bearer(alice))
        .send({ content: 'b', clientMessageId: 'cm-shared' });
      expectProblem(res, 409, 'CLIENT_MESSAGE_ID_REUSED');
    });

    it('reply with valid parentMessageId returns 201', async () => {
      const alice = await registerUser(app);
      const channel = await createChannel(app, alice);
      const parent = await http()
        .post(`/channels/${channel.id}/messages`)
        .set(bearer(alice))
        .send({ content: 'parent' });
      expect(parent.status).toBe(201);

      const res = await http()
        .post(`/channels/${channel.id}/messages`)
        .set(bearer(alice))
        .send({
          content: 'reply',
          parentMessageId: (parent.body as { id: string }).id,
        });
      expect(res.status).toBe(201);
      expect(
        (res.body as { parentMessageId: string | null }).parentMessageId,
      ).toBe((parent.body as { id: string }).id);
    });

    it('rejects parentMessageId from another channel or nonexistent with 400 INVALID_PARENT_MESSAGE', async () => {
      const alice = await registerUser(app);
      const bob = await registerUser(app);
      const channelA = await createChannel(app, alice);
      const channelB = await createChannel(app, bob);

      const parentInB = await http()
        .post(`/channels/${channelB.id}/messages`)
        .set(bearer(bob))
        .send({ content: 'parent-b' });
      expect(parentInB.status).toBe(201);

      expectProblem(
        await http()
          .post(`/channels/${channelA.id}/messages`)
          .set(bearer(alice))
          .send({
            content: 'x',
            parentMessageId: (parentInB.body as { id: string }).id,
          }),
        400,
        'INVALID_PARENT_MESSAGE',
      );
      expectProblem(
        await http()
          .post(`/channels/${channelA.id}/messages`)
          .set(bearer(alice))
          .send({
            content: 'x',
            parentMessageId: '00000000-0000-4000-8000-000000000000',
          }),
        400,
        'INVALID_PARENT_MESSAGE',
      );
    });

    it('publisher seam: publishMessageCreated called once on create, zero on replay', async () => {
      const alice = await registerUser(app);
      const channel = await createChannel(app, alice);
      const payload = { content: 'event', clientMessageId: 'cm-event' };

      const first = await http()
        .post(`/channels/${channel.id}/messages`)
        .set(bearer(alice))
        .send(payload);
      expect(first.status).toBe(201);
      expect(publishSpy).toHaveBeenCalledTimes(1);

      const second = await http()
        .post(`/channels/${channel.id}/messages`)
        .set(bearer(alice))
        .send(payload);
      expect(second.status).toBe(200);
      expect(publishSpy).toHaveBeenCalledTimes(1);
    });
  });
});
