import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ChannelDetail } from '../src/modules/channels/channels.types.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './app.js';
import { bearer, expectProblem, registerUser } from './chat-helpers.js';
import { truncateAll } from './db.js';

const NONEXISTENT_UUID = '00000000-0000-4000-8000-000000000000';

describe('channels-dm (e2e)', () => {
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

  describe('POST /channels/dm', () => {
    it('always returns 200 OK from both sides with identical id, type DM, name null, and reciprocal otherUser', async () => {
      const alice = await registerUser(app, { displayName: 'Alice' });
      const bob = await registerUser(app, { displayName: 'Bob' });

      const first = await http()
        .post('/channels/dm')
        .set(bearer(alice))
        .send({ userId: bob.id });

      expect(first.status).toBe(200);
      const firstBody = first.body as ChannelDetail;
      expect(firstBody).toMatchObject({
        type: 'DM',
        name: null,
        memberCount: 2,
        otherUser: { id: bob.id, displayName: 'Bob' },
      });

      const secondSameSide = await http()
        .post('/channels/dm')
        .set(bearer(alice))
        .send({ userId: bob.id });

      expect(secondSameSide.status).toBe(200);
      expect(secondSameSide.body as ChannelDetail).toMatchObject({
        id: firstBody.id,
        type: 'DM',
        name: null,
        otherUser: { id: bob.id, displayName: 'Bob' },
      });

      const secondOtherSide = await http()
        .post('/channels/dm')
        .set(bearer(bob))
        .send({ userId: alice.id });

      expect(secondOtherSide.status).toBe(200);
      expect(secondOtherSide.body as ChannelDetail).toMatchObject({
        id: firstBody.id,
        type: 'DM',
        name: null,
        otherUser: { id: alice.id, displayName: 'Alice' },
      });
    });

    it('handles concurrent race between alice -> bob and bob -> alice with [200, 200] and a single DM channel', async () => {
      const alice = await registerUser(app, { displayName: 'Alice' });
      const bob = await registerUser(app, { displayName: 'Bob' });

      const [resA, resB] = await Promise.all([
        http().post('/channels/dm').set(bearer(alice)).send({ userId: bob.id }),
        http().post('/channels/dm').set(bearer(bob)).send({ userId: alice.id }),
      ]);

      expect([resA.status, resB.status]).toEqual([200, 200]);

      const channelIdA = (resA.body as ChannelDetail).id;
      const channelIdB = (resB.body as ChannelDetail).id;
      expect(channelIdA).toBe(channelIdB);

      expect(await prisma.channel.count({ where: { type: 'DM' } })).toBe(1);
      expect(
        await prisma.channelMember.count({ where: { channelId: channelIdA } }),
      ).toBe(2);
    });

    it('rejects self-DM with 400 CANNOT_DM_SELF', async () => {
      const alice = await registerUser(app);

      const response = await http()
        .post('/channels/dm')
        .set(bearer(alice))
        .send({ userId: alice.id });

      expectProblem(response, 400, 'CANNOT_DM_SELF');
    });

    it('rejects unknown target user with 404 USER_NOT_FOUND', async () => {
      const alice = await registerUser(app);

      const response = await http()
        .post('/channels/dm')
        .set(bearer(alice))
        .send({ userId: NONEXISTENT_UUID });

      expectProblem(response, 404, 'USER_NOT_FOUND');
    });
  });

  describe('DM immutability', () => {
    it('blocks update, delete, membership mutations, and transfer with 400 DIRECT_CHANNEL_IMMUTABLE', async () => {
      const alice = await registerUser(app);
      const bob = await registerUser(app);
      const outsider = await registerUser(app);

      const dmRes = await http()
        .post('/channels/dm')
        .set(bearer(alice))
        .send({ userId: bob.id });
      expect(dmRes.status).toBe(200);
      const dm = dmRes.body as ChannelDetail;

      const responses = await Promise.all([
        http()
          .patch(`/channels/${dm.id}`)
          .set(bearer(alice))
          .send({ name: 'renamed-dm' }),
        http().delete(`/channels/${dm.id}`).set(bearer(alice)),
        http()
          .post(`/channels/${dm.id}/members`)
          .set(bearer(alice))
          .send({ userIds: [outsider.id] }),
        http()
          .delete(`/channels/${dm.id}/members/${bob.id}`)
          .set(bearer(alice)),
        http()
          .patch(`/channels/${dm.id}/members/${bob.id}`)
          .set(bearer(alice))
          .send({ role: 'ADMIN' }),
        http()
          .post(`/channels/${dm.id}/transfer`)
          .set(bearer(alice))
          .send({ userId: bob.id }),
      ]);

      for (const res of responses) {
        expectProblem(res, 400, 'DIRECT_CHANNEL_IMMUTABLE');
      }
    });

    it('blocks leaving a DM channel with 409 CANNOT_LEAVE_DIRECT', async () => {
      const alice = await registerUser(app);
      const bob = await registerUser(app);

      const dmRes = await http()
        .post('/channels/dm')
        .set(bearer(alice))
        .send({ userId: bob.id });
      expect(dmRes.status).toBe(200);
      const dm = dmRes.body as ChannelDetail;

      const leaveRes = await http()
        .delete(`/channels/${dm.id}/members/me`)
        .set(bearer(alice));

      expectProblem(leaveRes, 409, 'CANNOT_LEAVE_DIRECT');
    });
  });
});
