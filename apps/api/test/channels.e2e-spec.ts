import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ChannelDetail, ChannelSummary } from '../src/modules/channels/channels.types.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './app.js';
import { bearer, createChannel, expectProblem, registerUser, type TestUser } from './chat-helpers.js';
import { truncateAll } from './db.js';

const NONEXISTENT_UUID = '00000000-0000-4000-8000-000000000000';

describe('channels (e2e)', () => {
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

  async function promoteToAdmin(owner: TestUser, channelId: string, userId: string): Promise<void> {
    const res = await http().patch(`/channels/${channelId}/members/${userId}`).set(bearer(owner)).send({ role: 'ADMIN' });
    expect(res.status).toBe(204);
  }

  describe('Auth guard', () => {
    it('rejects unauthenticated GET /channels with 401', async () => {
      expectProblem(await http().get('/channels'), 401, 'MISSING_TOKEN');
    });
  });

  describe('POST /channels', () => {
    it('creates a PUBLIC channel by default with creator as OWNER', async () => {
      const alice = await registerUser(app, { displayName: 'Alice' });
      const res = await http().post('/channels').set(bearer(alice)).send({ name: 'general', description: 'Main channel' });

      expect(res.status).toBe(201);
      const body = res.body as ChannelDetail;
      expect(body).toMatchObject({
        type: 'PUBLIC',
        name: 'general',
        description: 'Main channel',
        createdById: alice.id,
        myRole: 'OWNER',
        memberCount: 1,
        otherUser: null,
      });
      expect(body.members).toEqual([expect.objectContaining({ id: alice.id, displayName: 'Alice', role: 'OWNER' })]);
    });

    it('creates a PRIVATE channel, deduplicates memberIds, and ignores creator in memberIds', async () => {
      const alice = await registerUser(app, { displayName: 'Alice' });
      const bob = await registerUser(app, { displayName: 'Bob' });
      const res = await http()
        .post('/channels')
        .set(bearer(alice))
        .send({ type: 'PRIVATE', name: 'secret-room', memberIds: [alice.id, bob.id, bob.id] });

      expect(res.status).toBe(201);
      const body = res.body as ChannelDetail;
      expect(body.type).toBe('PRIVATE');
      expect(body.myRole).toBe('OWNER');
      expect(body.memberCount).toBe(2);
      expect(body.members).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: alice.id, role: 'OWNER' }),
          expect.objectContaining({ id: bob.id, role: 'MEMBER' }),
        ]),
      );
    });

    it('rejects unknown memberIds with 400 UNKNOWN_MEMBER', async () => {
      const alice = await registerUser(app);
      const res = await http().post('/channels').set(bearer(alice)).send({ name: 'bad', memberIds: [NONEXISTENT_UUID] });
      expectProblem(res, 400, 'UNKNOWN_MEMBER');
    });

    it('rejects type DM with 400 VALIDATION_FAILED', async () => {
      const alice = await registerUser(app);
      const res = await http().post('/channels').set(bearer(alice)).send({ type: 'DM', name: 'invalid-dm' });
      expectProblem(res, 400, 'VALIDATION_FAILED');
    });
  });

  describe('GET /channels', () => {
    it('lists only my channels ordered by updatedAt DESC without description or role', async () => {
      const alice = await registerUser(app, { displayName: 'Alice' });
      const bob = await registerUser(app, { displayName: 'Bob' });
      const charlie = await registerUser(app, { displayName: 'Charlie' });

      const pub = await createChannel(app, alice, { type: 'PUBLIC', name: 'pub-chan', memberIds: [bob.id] });
      const priv = await createChannel(app, bob, { type: 'PRIVATE', name: 'priv-chan', memberIds: [alice.id] });
      await createChannel(app, charlie, { type: 'PUBLIC', name: 'stranger' });
      const deleted = await createChannel(app, alice, { name: 'deleted' });
      await http().delete(`/channels/${deleted.id}`).set(bearer(alice));

      const dmRes = await http().post('/channels/dm').set(bearer(alice)).send({ userId: bob.id });
      expect(dmRes.status).toBe(200);
      const dm = dmRes.body as ChannelDetail;

      const now = Date.now();
      await Promise.all([
        prisma.channel.update({ where: { id: priv.id }, data: { updatedAt: new Date(now - 20_000) } }),
        prisma.channel.update({ where: { id: dm.id }, data: { updatedAt: new Date(now - 10_000) } }),
        prisma.channel.update({ where: { id: pub.id }, data: { updatedAt: new Date(now) } }),
      ]);

      const response = await http().get('/channels').set(bearer(alice));
      expect(response.status).toBe(200);

      const list = response.body as ChannelSummary[];
      expect(list.map((c) => c.id)).toEqual([pub.id, dm.id, priv.id]);
      for (const summary of list) {
        expect('description' in summary).toBe(false);
        expect('role' in summary).toBe(false);
      }

      expect(list[0]).toMatchObject({
        id: pub.id,
        type: 'PUBLIC',
        name: 'pub-chan',
        memberCount: 2,
        lastReadAt: null,
        lastReadMessageId: null,
        lastMessage: null,
        otherUser: null,
      });
      expect(list[1]).toMatchObject({
        id: dm.id,
        type: 'DM',
        name: null,
        memberCount: 2,
        otherUser: { id: bob.id, displayName: 'Bob' },
      });
      expect(list[2]).toMatchObject({ id: priv.id, type: 'PRIVATE', name: 'priv-chan', memberCount: 2, otherUser: null });
    });

    it('includes latest active message preview and ignores soft-deleted messages', async () => {
      const alice = await registerUser(app);
      const channel = await createChannel(app, alice, { type: 'PUBLIC' });

      const active = await prisma.message.create({ data: { channelId: channel.id, senderId: alice.id, content: 'visible' } });
      await prisma.message.create({
        data: {
          channelId: channel.id,
          senderId: alice.id,
          content: 'soft deleted',
          createdAt: new Date(active.createdAt.getTime() + 1000),
          deletedAt: new Date(),
        },
      });

      const listRes = await http().get('/channels').set(bearer(alice));
      expect(listRes.status).toBe(200);
      const list = listRes.body as ChannelSummary[];
      expect(list[0]?.lastMessage).toMatchObject({
        id: active.id,
        content: 'visible',
        sender: { id: alice.id, displayName: alice.displayName },
      });
    });
  });

  describe('GET /channels/:channelId', () => {
    it('returns detail with myRole, description, and members without read-cursor fields', async () => {
      const alice = await registerUser(app, { displayName: 'Alice' });
      const bob = await registerUser(app, { displayName: 'Bob' });
      const channel = await createChannel(app, alice, { type: 'PRIVATE', description: 'Eng', memberIds: [bob.id] });

      const res = await http().get(`/channels/${channel.id}`).set(bearer(bob));
      expect(res.status).toBe(200);
      const body = res.body as ChannelDetail;
      expect(body.myRole).toBe('MEMBER');
      expect(body.description).toBe('Eng');
      expect(body.members).toHaveLength(2);
      for (const member of body.members) {
        expect('lastReadAt' in member).toBe(false);
        expect('lastReadMessageId' in member).toBe(false);
      }
    });
  });

  describe('POST /channels/:channelId/join', () => {
    it('allows a stranger to join a PUBLIC channel and is idempotent for existing OWNER', async () => {
      const owner = await registerUser(app);
      const stranger = await registerUser(app);
      const channel = await createChannel(app, owner, { type: 'PUBLIC' });

      const joinRes = await http().post(`/channels/${channel.id}/join`).set(bearer(stranger));
      expect(joinRes.status).toBe(200);
      expect(joinRes.body as ChannelDetail).toMatchObject({ id: channel.id, myRole: 'MEMBER', memberCount: 2 });

      const ownerJoin = await http().post(`/channels/${channel.id}/join`).set(bearer(owner));
      expect(ownerJoin.status).toBe(200);
      expect(ownerJoin.body as ChannelDetail).toMatchObject({ myRole: 'OWNER', memberCount: 2 });

      const row = await prisma.channelMember.findUniqueOrThrow({
        where: { channelId_userId: { channelId: channel.id, userId: owner.id } },
      });
      expect(row.role).toBe('OWNER');
    });

    it('returns uniform 403 CHANNEL_NOT_JOINABLE for PRIVATE, DM, soft-deleted, and nonexistent channels', async () => {
      const alice = await registerUser(app);
      const bob = await registerUser(app);
      const stranger = await registerUser(app);

      const priv = await createChannel(app, alice, { type: 'PRIVATE' });
      const deleted = await createChannel(app, alice, { type: 'PUBLIC' });
      await http().delete(`/channels/${deleted.id}`).set(bearer(alice));
      const dm = (await http().post('/channels/dm').set(bearer(alice)).send({ userId: bob.id })).body as ChannelDetail;

      for (const targetId of [priv.id, dm.id, deleted.id, NONEXISTENT_UUID]) {
        expectProblem(await http().post(`/channels/${targetId}/join`).set(bearer(stranger)), 403, 'CHANNEL_NOT_JOINABLE');
      }
    });
  });

  describe('PATCH, DELETE & BOLA', () => {
    it('allows OWNER & ADMIN to update channel, rejects MEMBER (403) and stranger (403)', async () => {
      const owner = await registerUser(app);
      const admin = await registerUser(app);
      const member = await registerUser(app);
      const stranger = await registerUser(app);
      const channel = await createChannel(app, owner, { type: 'PRIVATE', memberIds: [admin.id, member.id] });
      await promoteToAdmin(owner, channel.id, admin.id);

      const ownerPatch = await http().patch(`/channels/${channel.id}`).set(bearer(owner)).send({ name: 'by-owner' });
      expect(ownerPatch.status).toBe(200);
      expect((ownerPatch.body as ChannelDetail).name).toBe('by-owner');

      const adminPatch = await http().patch(`/channels/${channel.id}`).set(bearer(admin)).send({ description: 'by-admin' });
      expect(adminPatch.status).toBe(200);
      expect((adminPatch.body as ChannelDetail).description).toBe('by-admin');

      expectProblem(await http().patch(`/channels/${channel.id}`).set(bearer(member)).send({ name: 'm' }), 403, 'INSUFFICIENT_CHANNEL_ROLE');
      expectProblem(await http().patch(`/channels/${channel.id}`).set(bearer(stranger)).send({ name: 'x' }), 403, 'NOT_A_CHANNEL_MEMBER');
    });

    it('allows only OWNER to soft-delete channel (204), hiding it from members afterwards', async () => {
      const owner = await registerUser(app);
      const admin = await registerUser(app);
      const member = await registerUser(app);
      const channel = await createChannel(app, owner, { type: 'PRIVATE', memberIds: [admin.id, member.id] });
      await promoteToAdmin(owner, channel.id, admin.id);

      expectProblem(await http().delete(`/channels/${channel.id}`).set(bearer(member)), 403, 'INSUFFICIENT_CHANNEL_ROLE');
      expectProblem(await http().delete(`/channels/${channel.id}`).set(bearer(admin)), 403, 'INSUFFICIENT_CHANNEL_ROLE');
      expect((await http().delete(`/channels/${channel.id}`).set(bearer(owner))).status).toBe(204);

      expectProblem(await http().get(`/channels/${channel.id}`).set(bearer(member)), 403, 'NOT_A_CHANNEL_MEMBER');
      expectProblem(await http().get(`/channels/${channel.id}`).set(bearer(owner)), 403, 'NOT_A_CHANNEL_MEMBER');
    });

    it('blocks non-members and nonexistent UUIDs with 403 NOT_A_CHANNEL_MEMBER, and malformed UUIDs with 400', async () => {
      const owner = await registerUser(app);
      const stranger = await registerUser(app);
      const channel = await createChannel(app, owner, { type: 'PUBLIC' });

      const bola = await Promise.all([
        http().get(`/channels/${channel.id}`).set(bearer(stranger)),
        http().get(`/channels/${channel.id}/members`).set(bearer(stranger)),
        http().delete(`/channels/${channel.id}`).set(bearer(stranger)),
        http().get(`/channels/${NONEXISTENT_UUID}`).set(bearer(stranger)),
      ]);
      for (const res of bola) expectProblem(res, 403, 'NOT_A_CHANNEL_MEMBER');

      const badUuid = await Promise.all([
        http().get('/channels/not-a-uuid').set(bearer(owner)),
        http().patch('/channels/not-a-uuid').set(bearer(owner)).send({ name: 'new-name' }),
        http().delete('/channels/not-a-uuid').set(bearer(owner)),
        http().get('/channels/not-a-uuid/members').set(bearer(owner)),
        http().post('/channels/not-a-uuid/members').set(bearer(owner)).send({ userIds: [owner.id] }),
        http().delete('/channels/not-a-uuid/members/me').set(bearer(owner)),
        http().post('/channels/not-a-uuid/read').set(bearer(owner)),
      ]);
      for (const res of badUuid) expectProblem(res, 400, 'INVALID_CHANNEL_ID');
    });
  });
});
