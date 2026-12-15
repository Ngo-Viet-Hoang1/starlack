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
import type { SyncChannelResult } from '../src/modules/realtime/realtime-sync.service.js';
import { REALTIME_EVENTS } from '../src/modules/realtime/realtime.events.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import {
  bearer,
  createChannel,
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

type SyncAck =
  | { ok: true; channels: SyncChannelResult[] }
  | {
      ok: false;
      errorCode: 'UNAUTHORIZED' | 'VALIDATION_FAILED' | 'INTERNAL_ERROR';
    };

describe('realtime typing and sync (e2e)', () => {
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
    content: string,
  ): Promise<string> {
    const res = await http()
      .post(`/channels/${channelId}/messages`)
      .set(bearer(user))
      .send({ content });
    expect(res.status).toBe(201);
    return (res.body as { id: string }).id;
  }

  function emitSync(socket: Socket, payload: unknown): Promise<SyncAck> {
    return socket
      .timeout(2000)
      .emitWithAck(REALTIME_EVENTS.SYNC, payload) as Promise<SyncAck>;
  }

  it('throttles typing via Redis 2s TTL and excludes sender and outsiders', async () => {
    const alice = await registerUser(app);
    const bob = await registerUser(app);
    const carol = await registerUser(app);
    const channel = await createChannel(app, alice, {
      type: 'PRIVATE',
      memberIds: [bob.id],
    });

    const [aliceSocket, bobSocket, carolSocket] = await Promise.all([
      connect(alice),
      connect(bob),
      connect(carol),
    ]);

    const bobEvents: unknown[] = [];
    bobSocket.on(REALTIME_EVENTS.TYPING, (payload: unknown) => {
      bobEvents.push(payload);
    });

    const aliceSilent = expectNoEvent(aliceSocket, REALTIME_EVENTS.TYPING);
    const carolSilent = expectNoEvent(carolSocket, REALTIME_EVENTS.TYPING);

    for (let i = 0; i < 5; i++) {
      aliceSocket.emit(REALTIME_EVENTS.TYPING, { channelId: channel.id });
    }

    await Promise.all([aliceSilent, carolSilent]);
    expect(bobEvents).toEqual([{ channelId: channel.id, userId: alice.id }]);

    await new Promise((resolve) => setTimeout(resolve, 2100));

    const secondTyping = waitForEvent<{ channelId: string; userId: string }>(
      bobSocket,
      REALTIME_EVENTS.TYPING,
    );
    aliceSocket.emit(REALTIME_EVENTS.TYPING, { channelId: channel.id });
    expect(await secondTyping).toEqual({
      channelId: channel.id,
      userId: alice.id,
    });
  });

  it('ignores typing events from users outside the channel', async () => {
    const alice = await registerUser(app);
    const bob = await registerUser(app);
    const carol = await registerUser(app);
    const channel = await createChannel(app, alice, {
      type: 'PRIVATE',
      memberIds: [bob.id],
    });

    const [bobSocket, carolSocket] = await Promise.all([
      connect(bob),
      connect(carol),
    ]);

    const bobSilent = expectNoEvent(bobSocket, REALTIME_EVENTS.TYPING);
    carolSocket.emit(REALTIME_EVENTS.TYPING, { channelId: channel.id });
    await bobSilent;
  });

  it('syncs all 5 missed messages in ASC order without duplicates after reconnect', async () => {
    const alice = await registerUser(app);
    const bob = await registerUser(app);
    const channel = await createChannel(app, alice, { memberIds: [bob.id] });

    const bobSocket = await connect(bob);
    const m0 = await sendMessage(alice, channel.id, 'anchor');

    bobSocket.close();

    const missedIds: string[] = [];
    for (let i = 1; i <= 5; i++) {
      missedIds.push(await sendMessage(alice, channel.id, `missed-${i}`));
    }

    const reconnectedBob = await connect(bob);
    const ack = await emitSync(reconnectedBob, {
      channels: [{ channelId: channel.id, lastMessageId: m0 }],
    });

    expect(ack.ok).toBe(true);
    if (!ack.ok) return;

    expect(ack.channels).toHaveLength(1);
    expect(ack.channels[0]?.channelId).toBe(channel.id);
    expect(ack.channels[0]?.items.map((m) => m.id)).toEqual(missedIds);
    expect(ack.channels[0]?.hasMore).toBe(false);
    expect(ack.channels[0]?.nextCursor).toBeNull();
  });

  it('paginates sync results with limit, hasMore, and nextCursor', async () => {
    const alice = await registerUser(app);
    const bob = await registerUser(app);
    const channel = await createChannel(app, alice, { memberIds: [bob.id] });

    const m0 = await sendMessage(alice, channel.id, 'anchor');
    const missedIds: string[] = [];
    for (let i = 1; i <= 5; i++) {
      missedIds.push(await sendMessage(alice, channel.id, `msg-${i}`));
    }

    const bobSocket = await connect(bob);
    const ack = await emitSync(bobSocket, {
      channels: [{ channelId: channel.id, lastMessageId: m0 }],
      limit: 2,
    });

    expect(ack.ok).toBe(true);
    if (!ack.ok) return;

    expect(ack.channels[0]?.items.map((m) => m.id)).toEqual(
      missedIds.slice(0, 2),
    );
    expect(ack.channels[0]?.hasMore).toBe(true);
    expect(ack.channels[0]?.nextCursor).toBeTruthy();
  });

  it('enforces BOLA, cross-channel anchor isolation, and payload validation on sync', async () => {
    const alice = await registerUser(app);
    const bob = await registerUser(app);
    const shared = await createChannel(app, alice, {
      type: 'PRIVATE',
      memberIds: [bob.id],
    });
    const aliceOnly = await createChannel(app, alice, { type: 'PRIVATE' });

    const sharedAnchor = await sendMessage(alice, shared.id, 'shared-0');
    const sharedNew = await sendMessage(alice, shared.id, 'shared-1');
    const secretAnchor = await sendMessage(alice, aliceOnly.id, 'secret-0');
    await sendMessage(alice, aliceOnly.id, 'secret-1');

    const bobSocket = await connect(bob);

    const scoped = await emitSync(bobSocket, {
      channels: [
        { channelId: shared.id, lastMessageId: sharedAnchor },
        { channelId: aliceOnly.id, lastMessageId: secretAnchor },
      ],
    });
    expect(scoped.ok).toBe(true);
    if (!scoped.ok) return;

    expect(scoped.channels.map((c) => c.channelId)).toEqual([shared.id]);
    expect(scoped.channels[0]?.items.map((m) => m.id)).toEqual([sharedNew]);

    const crossAnchor = await emitSync(bobSocket, {
      channels: [{ channelId: shared.id, lastMessageId: secretAnchor }],
    });
    expect(crossAnchor).toEqual({
      ok: true,
      channels: [
        { channelId: shared.id, items: [], hasMore: false, nextCursor: null },
      ],
    });

    const invalid = await emitSync(bobSocket, { channels: [] });
    expect(invalid).toEqual({ ok: false, errorCode: 'VALIDATION_FAILED' });
  });
});
