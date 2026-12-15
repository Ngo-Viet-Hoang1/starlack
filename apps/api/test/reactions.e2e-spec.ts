import type { INestApplication } from '@nestjs/common';
import type { Socket } from 'socket.io-client';
import request from 'supertest';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';
import type { ReactionUpdateEvent } from '../src/modules/reactions/reactions.types.js';
import { REALTIME_EVENTS } from '../src/modules/realtime/realtime.events.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  bearer,
  createChannel,
  expectProblem,
  registerUser,
  type TestUser,
} from './chat-helpers.js';
import { truncateAll } from './db.js';
import {
  connectSocket,
  createListeningTestApp,
  expectNoEvent,
  waitForEvent,
} from './socket-helpers.js';

const NONEXISTENT_UUID = '00000000-0000-4000-8000-000000000000';

describe('reactions (e2e)', () => {
  let app: INestApplication;
  let url: string;
  let prisma: PrismaService;
  let sockets: Socket[] = [];

  beforeAll(async () => {
    ({ app, url } = await createListeningTestApp());
    prisma = app.get(PrismaService);
  });

  beforeEach(async () => {
    await truncateAll(prisma);
  });

  afterEach(() => {
    for (const socket of sockets) {
      socket.close();
    }
    sockets = [];
  });

  afterAll(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  async function connect(user: TestUser): Promise<Socket> {
    const { socket } = await connectSocket(url, { token: user.token });
    sockets.push(socket);
    return socket;
  }

  async function sendMessage(
    user: TestUser,
    channelId: string,
    content = 'hello',
  ): Promise<string> {
    const res = await http()
      .post(`/channels/${channelId}/messages`)
      .set(bearer(user))
      .send({ content });
    expect(res.status).toBe(201);
    return (res.body as { id: string }).id;
  }

  function addReaction(
    user: TestUser,
    messageId: string,
    body: Record<string, unknown>,
  ): Promise<request.Response> {
    return http()
      .post(`/messages/${messageId}/reactions`)
      .set(bearer(user))
      .send(body);
  }

  function removeReaction(
    user: TestUser,
    messageId: string,
    emoji: string,
  ): Promise<request.Response> {
    return http()
      .delete(`/messages/${messageId}/reactions/${encodeURIComponent(emoji)}`)
      .set(bearer(user));
  }

  it('enforces auth and uniform 403 for outsider, nonexistent, and soft-deleted messages', async () => {
    const alice = await registerUser(app);
    const outsider = await registerUser(app);
    const channel = await createChannel(app, alice, { type: 'PRIVATE' });
    const messageId = await sendMessage(alice, channel.id);

    expectProblem(
      await http()
        .post(`/messages/${messageId}/reactions`)
        .send({ emoji: '👍' }),
      401,
      'MISSING_TOKEN',
    );
    expectProblem(
      await http().delete(
        `/messages/${messageId}/reactions/${encodeURIComponent('👍')}`,
      ),
      401,
      'MISSING_TOKEN',
    );

    expectProblem(
      await addReaction(outsider, messageId, { emoji: '👍' }),
      403,
      'NOT_A_CHANNEL_MEMBER',
    );
    expectProblem(
      await removeReaction(outsider, messageId, '👍'),
      403,
      'NOT_A_CHANNEL_MEMBER',
    );

    expectProblem(
      await addReaction(alice, NONEXISTENT_UUID, { emoji: '👍' }),
      403,
      'NOT_A_CHANNEL_MEMBER',
    );
    expectProblem(
      await removeReaction(alice, NONEXISTENT_UUID, '👍'),
      403,
      'NOT_A_CHANNEL_MEMBER',
    );

    await prisma.message.update({
      where: { id: messageId },
      data: { deletedAt: new Date() },
    });

    expectProblem(
      await addReaction(alice, messageId, { emoji: '👍' }),
      403,
      'NOT_A_CHANNEL_MEMBER',
    );
    expectProblem(
      await removeReaction(alice, messageId, '👍'),
      403,
      'NOT_A_CHANNEL_MEMBER',
    );
  });

  it('rejects invalid emoji payloads with 400 VALIDATION_FAILED', async () => {
    const alice = await registerUser(app);
    const channel = await createChannel(app, alice);
    const messageId = await sendMessage(alice, channel.id);

    const invalidBodies: Array<Record<string, unknown>> = [
      { emoji: '' },
      { emoji: '   ' },
      { emoji: 'x'.repeat(33) },
      { emoji: '👍', extra: 1 },
    ];

    for (const body of invalidBodies) {
      expectProblem(
        await addReaction(alice, messageId, body),
        400,
        'VALIDATION_FAILED',
      );
    }
  });

  it('adds reaction idempotently and broadcasts reaction:update only on first insert', async () => {
    const alice = await registerUser(app);
    const bob = await registerUser(app);
    const channel = await createChannel(app, alice, { memberIds: [bob.id] });
    const messageId = await sendMessage(alice, channel.id);
    const bobSocket = await connect(bob);

    const addedEvent = waitForEvent<ReactionUpdateEvent>(
      bobSocket,
      REALTIME_EVENTS.REACTION_UPDATE,
    );
    const first = await addReaction(alice, messageId, { emoji: '👍' });
    expect(first.status).toBe(201);
    expect(first.body).toEqual({ messageId, userId: alice.id, emoji: '👍' });
    expect(await addedEvent).toEqual({
      channelId: channel.id,
      messageId,
      userId: alice.id,
      emoji: '👍',
      action: 'added',
    });

    const silentOnDup = expectNoEvent(
      bobSocket,
      REALTIME_EVENTS.REACTION_UPDATE,
    );
    const second = await addReaction(alice, messageId, { emoji: '👍' });
    expect(second.status).toBe(200);
    await silentOnDup;

    expect(await prisma.reaction.count({ where: { messageId } })).toBe(1);
  });

  it('supports multiple emojis and multiple users on the same message', async () => {
    const alice = await registerUser(app);
    const bob = await registerUser(app);
    const channel = await createChannel(app, alice, { memberIds: [bob.id] });
    const messageId = await sendMessage(alice, channel.id);

    expect((await addReaction(alice, messageId, { emoji: '👍' })).status).toBe(
      201,
    );
    expect((await addReaction(alice, messageId, { emoji: '🔥' })).status).toBe(
      201,
    );
    expect((await addReaction(bob, messageId, { emoji: '👍' })).status).toBe(
      201,
    );

    expect(await prisma.reaction.count({ where: { messageId } })).toBe(3);
  });

  it('removes reaction idempotently and broadcasts reaction:update only when deleted', async () => {
    const alice = await registerUser(app);
    const bob = await registerUser(app);
    const channel = await createChannel(app, alice, { memberIds: [bob.id] });
    const messageId = await sendMessage(alice, channel.id);
    expect((await addReaction(alice, messageId, { emoji: '👍' })).status).toBe(
      201,
    );

    const bobSocket = await connect(bob);

    const removedEvent = waitForEvent<ReactionUpdateEvent>(
      bobSocket,
      REALTIME_EVENTS.REACTION_UPDATE,
    );
    const first = await removeReaction(alice, messageId, '👍');
    expect(first.status).toBe(204);
    expect(await removedEvent).toEqual({
      channelId: channel.id,
      messageId,
      userId: alice.id,
      emoji: '👍',
      action: 'removed',
    });

    const silentOnRepeat = expectNoEvent(
      bobSocket,
      REALTIME_EVENTS.REACTION_UPDATE,
    );
    const second = await removeReaction(alice, messageId, '👍');
    expect(second.status).toBe(204);
    await silentOnRepeat;
  });

  it('never broadcasts reaction:update to users outside the channel', async () => {
    const alice = await registerUser(app);
    const bob = await registerUser(app);
    const carol = await registerUser(app);
    const channel = await createChannel(app, alice, {
      type: 'PRIVATE',
      memberIds: [bob.id],
    });
    const messageId = await sendMessage(alice, channel.id);

    const [bobSocket, carolSocket] = await Promise.all([
      connect(bob),
      connect(carol),
    ]);

    const bobAdd = waitForEvent<ReactionUpdateEvent>(
      bobSocket,
      REALTIME_EVENTS.REACTION_UPDATE,
    );
    const carolAddSilent = expectNoEvent(
      carolSocket,
      REALTIME_EVENTS.REACTION_UPDATE,
    );
    expect((await addReaction(alice, messageId, { emoji: '👍' })).status).toBe(
      201,
    );
    await Promise.all([bobAdd, carolAddSilent]);

    const bobRemove = waitForEvent<ReactionUpdateEvent>(
      bobSocket,
      REALTIME_EVENTS.REACTION_UPDATE,
    );
    const carolRemoveSilent = expectNoEvent(
      carolSocket,
      REALTIME_EVENTS.REACTION_UPDATE,
    );
    expect((await removeReaction(alice, messageId, '👍')).status).toBe(204);
    await Promise.all([bobRemove, carolRemoveSilent]);
  });
});
