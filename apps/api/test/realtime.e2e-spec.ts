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
import type { ChannelDetail } from '../src/modules/channels/channels.types.js';
import type { MessageDto } from '../src/modules/messages/messages.types.js';
import { ChatGateway } from '../src/modules/realtime/chat.gateway.js';
import {
  REALTIME_EVENTS,
  channelRoom,
} from '../src/modules/realtime/realtime.events.js';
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
  expectConnectRejected,
  expectNoEvent,
  waitForEvent,
  type ConnectOptions,
  type SessionReady,
} from './socket-helpers.js';

describe('realtime (e2e)', () => {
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

  async function open(
    options: ConnectOptions,
  ): Promise<{ socket: Socket; ready: SessionReady }> {
    const result = await connectSocket(url, options);
    sockets.push(result.socket);
    return result;
  }

  function connect(
    user: TestUser,
  ): Promise<{ socket: Socket; ready: SessionReady }> {
    return open({ token: user.token });
  }

  function send(
    user: TestUser,
    channelId: string,
    body: { content: string; clientMessageId?: string },
  ): Promise<request.Response> {
    return http()
      .post(`/channels/${channelId}/messages`)
      .set(bearer(user))
      .send(body);
  }

  it('rejects handshake without token with MISSING_TOKEN', async () => {
    const code = await expectConnectRejected(url, {});
    expect(code).toBe('MISSING_TOKEN');
  });

  it('rejects handshake with malformed token with INVALID_TOKEN', async () => {
    const code = await expectConnectRejected(url, { token: 'not-a-jwt' });
    expect(code).toBe('INVALID_TOKEN');
  });

  it('authenticates handshake via Authorization Bearer header', async () => {
    const alice = await registerUser(app);
    const { ready } = await open({ bearerHeader: alice.token });
    expect(ready.channelIds).toEqual([]);
  });

  it('joins only active channels the user belongs to on session:ready', async () => {
    const alice = await registerUser(app);
    const bob = await registerUser(app);

    const channelA = await createChannel(app, alice, { name: 'chan-a' });
    const channelC = await createChannel(app, alice, { name: 'chan-c' });
    const channelD = await createChannel(app, alice, { name: 'chan-d' });
    await createChannel(app, bob, { name: 'chan-b' });

    await prisma.channel.update({
      where: { id: channelD.id },
      data: { deletedAt: new Date() },
    });

    const { ready } = await connect(alice);
    expect([...ready.channelIds].sort()).toEqual(
      [channelA.id, channelC.id].sort(),
    );
  });

  it('broadcasts message:new to channel members including sender and excludes outsiders', async () => {
    const alice = await registerUser(app);
    const bob = await registerUser(app);
    const carol = await registerUser(app);

    const channel = await createChannel(app, alice, {
      type: 'PRIVATE',
      memberIds: [bob.id],
    });

    const [
      { socket: aliceSocket },
      { socket: bobSocket },
      { socket: carolSocket },
    ] = await Promise.all([connect(alice), connect(bob), connect(carol)]);

    const aliceReceived = waitForEvent<MessageDto>(
      aliceSocket,
      REALTIME_EVENTS.MESSAGE_NEW,
    );
    const bobReceived = waitForEvent<MessageDto>(
      bobSocket,
      REALTIME_EVENTS.MESSAGE_NEW,
    );
    const carolSilent = expectNoEvent(carolSocket, REALTIME_EVENTS.MESSAGE_NEW);

    const res = await send(alice, channel.id, { content: 'hello room' });
    expect(res.status).toBe(201);

    const [aliceMsg, bobMsg] = await Promise.all([
      aliceReceived,
      bobReceived,
      carolSilent,
    ]);
    expect(aliceMsg).toEqual(res.body);
    expect(bobMsg).toEqual(res.body);
  });

  it('does not re-broadcast message:new on idempotent replay', async () => {
    const alice = await registerUser(app);
    const bob = await registerUser(app);
    const channel = await createChannel(app, alice, { memberIds: [bob.id] });

    const { socket: bobSocket } = await connect(bob);

    const firstEvent = waitForEvent<MessageDto>(
      bobSocket,
      REALTIME_EVENTS.MESSAGE_NEW,
    );
    const first = await send(alice, channel.id, {
      content: 'once only',
      clientMessageId: 'cm-rt-1',
    });
    expect(first.status).toBe(201);
    expect(await firstEvent).toEqual(first.body);

    const replaySilent = expectNoEvent(bobSocket, REALTIME_EVENTS.MESSAGE_NEW);
    const second = await send(alice, channel.id, {
      content: 'once only',
      clientMessageId: 'cm-rt-1',
    });
    expect(second.status).toBe(200);
    await replaySilent;
  });

  it('syncs rooms live when adding a member or opening a DM without reconnecting', async () => {
    const alice = await registerUser(app);
    const bob = await registerUser(app);
    const carol = await registerUser(app);

    const priv = await createChannel(app, alice, { type: 'PRIVATE' });

    const [{ socket: bobSocket }, { socket: carolSocket }] = await Promise.all([
      connect(bob),
      connect(carol),
    ]);

    const addRes = await http()
      .post(`/channels/${priv.id}/members`)
      .set(bearer(alice))
      .send({ userIds: [bob.id] });
    expect(addRes.status).toBe(200);

    const bobReceived = waitForEvent<MessageDto>(
      bobSocket,
      REALTIME_EVENTS.MESSAGE_NEW,
    );
    const privMsg = await send(alice, priv.id, { content: 'welcome bob' });
    expect(privMsg.status).toBe(201);
    expect(await bobReceived).toEqual(privMsg.body);

    const dmRes = await http()
      .post('/channels/dm')
      .set(bearer(alice))
      .send({ userId: carol.id });
    expect(dmRes.status).toBe(200);
    const dm = dmRes.body as ChannelDetail;

    const carolReceived = waitForEvent<MessageDto>(
      carolSocket,
      REALTIME_EVENTS.MESSAGE_NEW,
    );
    const dmMsg = await send(alice, dm.id, { content: 'hi carol' });
    expect(dmMsg.status).toBe(201);
    expect(await carolReceived).toEqual(dmMsg.body);
  });

  it('stops realtime delivery immediately after a member is removed or leaves', async () => {
    const alice = await registerUser(app);
    const bob = await registerUser(app);
    const dave = await registerUser(app);

    const priv = await createChannel(app, alice, {
      type: 'PRIVATE',
      memberIds: [bob.id, dave.id],
    });

    const [
      { socket: aliceSocket },
      { socket: bobSocket },
      { socket: daveSocket },
    ] = await Promise.all([connect(alice), connect(bob), connect(dave)]);

    const kickRes = await http()
      .delete(`/channels/${priv.id}/members/${bob.id}`)
      .set(bearer(alice));
    expect(kickRes.status).toBe(204);

    const leaveRes = await http()
      .delete(`/channels/${priv.id}/members/me`)
      .set(bearer(dave));
    expect(leaveRes.status).toBe(204);

    const aliceReceived = waitForEvent<MessageDto>(
      aliceSocket,
      REALTIME_EVENTS.MESSAGE_NEW,
    );
    const bobSilent = expectNoEvent(bobSocket, REALTIME_EVENTS.MESSAGE_NEW);
    const daveSilent = expectNoEvent(daveSocket, REALTIME_EVENTS.MESSAGE_NEW);

    const res = await send(alice, priv.id, { content: 'after removal' });
    expect(res.status).toBe(201);

    const [aliceMsg] = await Promise.all([
      aliceReceived,
      bobSilent,
      daveSilent,
    ]);
    expect(aliceMsg).toEqual(res.body);
  });

  it('evicts all sockets from the room and blocks sending when a channel is deleted', async () => {
    const alice = await registerUser(app);
    const bob = await registerUser(app);
    const channel = await createChannel(app, alice, { memberIds: [bob.id] });

    await Promise.all([connect(alice), connect(bob)]);

    const deleteRes = await http()
      .delete(`/channels/${channel.id}`)
      .set(bearer(alice));
    expect(deleteRes.status).toBe(204);

    const remaining = await app
      .get(ChatGateway)
      .server.in(channelRoom(channel.id))
      .fetchSockets();
    expect(remaining).toHaveLength(0);

    expectProblem(
      await send(alice, channel.id, { content: 'too late' }),
      403,
      'NOT_A_CHANNEL_MEMBER',
    );
  });
});
