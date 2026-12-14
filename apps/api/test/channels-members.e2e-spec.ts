import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type {
  ChannelDetail,
  ChannelMemberDto,
  ChannelSummary,
} from '../src/modules/channels/channels.types.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './app.js';
import { bearer, createChannel, expectProblem, registerUser, type TestUser } from './chat-helpers.js';
import { truncateAll } from './db.js';

const NONEXISTENT_UUID = '00000000-0000-4000-8000-000000000000';

describe('channels-members (e2e)', () => {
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

  describe('GET & POST /channels/:channelId/members', () => {
    it('lists members with { id, displayName, role, joinedAt } and no read-cursor fields', async () => {
      const owner = await registerUser(app, { displayName: 'Alice' });
      const member = await registerUser(app, { displayName: 'Bob' });
      const channel = await createChannel(app, owner, { type: 'PRIVATE', memberIds: [member.id] });

      const res = await http().get(`/channels/${channel.id}/members`).set(bearer(member));
      expect(res.status).toBe(200);
      const members = res.body as ChannelMemberDto[];
      expect(members).toHaveLength(2);
      for (const m of members) {
        expect('lastReadAt' in m).toBe(false);
        expect('lastReadMessageId' in m).toBe(false);
        expect(Object.keys(m).sort()).toEqual(['displayName', 'id', 'joinedAt', 'role']);
      }
    });

    it('allows OWNER & ADMIN to add members idempotently preserving OWNER role, rejects MEMBER and unknown user', async () => {
      const owner = await registerUser(app);
      const admin = await registerUser(app);
      const member = await registerUser(app);
      const newOne = await registerUser(app);
      const newTwo = await registerUser(app);
      const channel = await createChannel(app, owner, { type: 'PRIVATE', memberIds: [admin.id, member.id] });
      await promoteToAdmin(owner, channel.id, admin.id);

      expectProblem(
        await http().post(`/channels/${channel.id}/members`).set(bearer(member)).send({ userIds: [newOne.id] }),
        403,
        'INSUFFICIENT_CHANNEL_ROLE',
      );
      expectProblem(
        await http().post(`/channels/${channel.id}/members`).set(bearer(owner)).send({ userIds: [NONEXISTENT_UUID] }),
        400,
        'UNKNOWN_MEMBER',
      );

      const byAdmin = await http()
        .post(`/channels/${channel.id}/members`)
        .set(bearer(admin))
        .send({ userIds: [newOne.id, owner.id] });
      expect(byAdmin.status).toBe(200);
      expect((byAdmin.body as ChannelDetail).memberCount).toBe(4);

      const byOwner = await http()
        .post(`/channels/${channel.id}/members`)
        .set(bearer(owner))
        .send({ userIds: [newOne.id, newTwo.id] });
      expect(byOwner.status).toBe(200);
      const detail = byOwner.body as ChannelDetail;
      expect(detail.memberCount).toBe(5);
      expect(detail.members.find((m) => m.id === owner.id)?.role).toBe('OWNER');
    });
  });

  describe('DELETE /channels/:channelId/members/:userId', () => {
    it('enforces removal hierarchy, owner protection, self-kick, and missing targets', async () => {
      const owner = await registerUser(app);
      const admin1 = await registerUser(app);
      const admin2 = await registerUser(app);
      const member1 = await registerUser(app);
      const member2 = await registerUser(app);
      const stranger = await registerUser(app);

      const channel = await createChannel(app, owner, {
        type: 'PRIVATE',
        memberIds: [admin1.id, admin2.id, member1.id, member2.id],
      });
      await promoteToAdmin(owner, channel.id, admin1.id);
      await promoteToAdmin(owner, channel.id, admin2.id);

      expectProblem(
        await http().delete(`/channels/${channel.id}/members/${member2.id}`).set(bearer(member1)),
        403,
        'INSUFFICIENT_CHANNEL_ROLE',
      );
      expect((await http().delete(`/channels/${channel.id}/members/${member1.id}`).set(bearer(admin1))).status).toBe(204);
      expectProblem(
        await http().delete(`/channels/${channel.id}/members/${admin2.id}`).set(bearer(admin1)),
        403,
        'INSUFFICIENT_CHANNEL_ROLE',
      );
      expectProblem(
        await http().delete(`/channels/${channel.id}/members/${owner.id}`).set(bearer(admin1)),
        409,
        'OWNER_CANNOT_BE_REMOVED',
      );
      expectProblem(
        await http().delete(`/channels/${channel.id}/members/${owner.id}`).set(bearer(owner)),
        400,
        'USE_LEAVE_ENDPOINT',
      );
      expectProblem(
        await http().delete(`/channels/${channel.id}/members/${stranger.id}`).set(bearer(owner)),
        404,
        'MEMBER_NOT_FOUND',
      );
      expect((await http().delete(`/channels/${channel.id}/members/${admin2.id}`).set(bearer(owner))).status).toBe(204);

      const membersRes = await http().get(`/channels/${channel.id}/members`).set(bearer(owner));
      expect(membersRes.status).toBe(200);
      const ids = (membersRes.body as ChannelMemberDto[]).map((m) => m.id);
      expect(ids).toEqual(expect.arrayContaining([owner.id, admin1.id, member2.id]));
      expect(ids).toHaveLength(3);
    });
  });

  describe('PATCH /channels/:channelId/members/:userId & POST /channels/:channelId/transfer', () => {
    it('restricts role changes and ownership transfer to OWNER with invariants', async () => {
      const owner = await registerUser(app);
      const admin = await registerUser(app);
      const member = await registerUser(app);
      const stranger = await registerUser(app);
      const channel = await createChannel(app, owner, { type: 'PRIVATE', memberIds: [admin.id, member.id] });
      await promoteToAdmin(owner, channel.id, admin.id);

      expectProblem(
        await http().patch(`/channels/${channel.id}/members/${member.id}`).set(bearer(admin)).send({ role: 'ADMIN' }),
        403,
        'INSUFFICIENT_CHANNEL_ROLE',
      );
      expectProblem(
        await http().patch(`/channels/${channel.id}/members/${owner.id}`).set(bearer(owner)).send({ role: 'MEMBER' }),
        409,
        'CANNOT_CHANGE_OWNER_ROLE',
      );
      expectProblem(
        await http().patch(`/channels/${channel.id}/members/${stranger.id}`).set(bearer(owner)).send({ role: 'ADMIN' }),
        404,
        'MEMBER_NOT_FOUND',
      );
      expect(
        (await http().patch(`/channels/${channel.id}/members/${admin.id}`).set(bearer(owner)).send({ role: 'MEMBER' })).status,
      ).toBe(204);

      expectProblem(
        await http().post(`/channels/${channel.id}/transfer`).set(bearer(member)).send({ userId: admin.id }),
        403,
        'INSUFFICIENT_CHANNEL_ROLE',
      );
      expectProblem(
        await http().post(`/channels/${channel.id}/transfer`).set(bearer(owner)).send({ userId: owner.id }),
        400,
        'ALREADY_OWNER',
      );
      expectProblem(
        await http().post(`/channels/${channel.id}/transfer`).set(bearer(owner)).send({ userId: stranger.id }),
        404,
        'MEMBER_NOT_FOUND',
      );

      expect((await http().post(`/channels/${channel.id}/transfer`).set(bearer(owner)).send({ userId: member.id })).status).toBe(204);

      const detail = (await http().get(`/channels/${channel.id}`).set(bearer(member))).body as ChannelDetail;
      expect(detail.members.find((m) => m.id === owner.id)?.role).toBe('ADMIN');
      expect(detail.members.find((m) => m.id === member.id)?.role).toBe('OWNER');
      expect(await prisma.channelMember.count({ where: { channelId: channel.id, role: 'OWNER' } })).toBe(1);
    });

    it('serializes concurrent ownership transfers ([204, 403]) with exact 1 OWNER matching winner', async () => {
      const owner = await registerUser(app);
      const userA = await registerUser(app);
      const userB = await registerUser(app);
      const channel = await createChannel(app, owner, { type: 'PRIVATE', memberIds: [userA.id, userB.id] });

      const [r1, r2] = await Promise.all([
        http().post(`/channels/${channel.id}/transfer`).set(bearer(owner)).send({ userId: userA.id }),
        http().post(`/channels/${channel.id}/transfer`).set(bearer(owner)).send({ userId: userB.id }),
      ]);

      expect([r1.status, r2.status].sort((a, b) => a - b)).toEqual([204, 403]);
      const owners = await prisma.channelMember.findMany({
        where: { channelId: channel.id, role: 'OWNER' },
        select: { userId: true },
      });
      expect(owners).toHaveLength(1);
      expect(owners[0]?.userId).toBe(r1.status === 204 ? userA.id : userB.id);
    });
  });

  describe('DELETE /channels/:channelId/members/me', () => {
    it('allows MEMBER/ADMIN to leave, blocks OWNER with others, and soft-deletes when sole OWNER leaves', async () => {
      const owner = await registerUser(app);
      const admin = await registerUser(app);
      const member = await registerUser(app);
      const channel = await createChannel(app, owner, { type: 'PRIVATE', memberIds: [admin.id, member.id] });
      await promoteToAdmin(owner, channel.id, admin.id);

      expectProblem(await http().delete(`/channels/${channel.id}/members/me`).set(bearer(owner)), 409, 'OWNER_MUST_TRANSFER');
      expect((await http().delete(`/channels/${channel.id}/members/me`).set(bearer(member))).status).toBe(204);
      expect((await http().delete(`/channels/${channel.id}/members/me`).set(bearer(admin))).status).toBe(204);
      expect((await http().delete(`/channels/${channel.id}/members/me`).set(bearer(owner))).status).toBe(204);

      const row = await prisma.channel.findUniqueOrThrow({ where: { id: channel.id } });
      expect(row.deletedAt).not.toBeNull();
    });
  });

  describe('POST /channels/:channelId/read', () => {
    it('updates lastReadAt and lastReadMessageId visible in GET /channels, rejecting invalid messages', async () => {
      const alice = await registerUser(app);
      const channel = await createChannel(app, alice, { type: 'PUBLIC' });
      const otherChannel = await createChannel(app, alice, { type: 'PUBLIC' });

      expect((await http().post(`/channels/${channel.id}/read`).set(bearer(alice))).status).toBe(204);
      const afterEmpty = ((await http().get('/channels').set(bearer(alice))).body as ChannelSummary[]).find((c) => c.id === channel.id);
      expect(afterEmpty?.lastReadAt).not.toBeNull();
      expect(afterEmpty?.lastReadMessageId).toBeNull();

      const msgInChannel = await prisma.message.create({ data: { channelId: channel.id, senderId: alice.id, content: 'Hi' } });
      const msgOtherChannel = await prisma.message.create({ data: { channelId: otherChannel.id, senderId: alice.id, content: 'Other' } });
      const deletedMsg = await prisma.message.create({
        data: { channelId: channel.id, senderId: alice.id, content: 'Deleted', deletedAt: new Date() },
      });

      expect(
        (await http().post(`/channels/${channel.id}/read`).set(bearer(alice)).send({ lastReadMessageId: msgInChannel.id })).status,
      ).toBe(204);
      const afterValid = ((await http().get('/channels').set(bearer(alice))).body as ChannelSummary[]).find((c) => c.id === channel.id);
      expect(afterValid?.lastReadAt).not.toBeNull();
      expect(afterValid?.lastReadMessageId).toBe(msgInChannel.id);

      for (const badId of [msgOtherChannel.id, NONEXISTENT_UUID, deletedMsg.id]) {
        expectProblem(
          await http().post(`/channels/${channel.id}/read`).set(bearer(alice)).send({ lastReadMessageId: badId }),
          400,
          'MESSAGE_NOT_FOUND_IN_CHANNEL',
        );
      }
    });
  });
});
