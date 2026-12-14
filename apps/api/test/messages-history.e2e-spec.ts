import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './app.js';
import { bearer, createChannel, expectProblem, registerUser } from './chat-helpers.js';
import { truncateAll } from './db.js';

describe('messages history (e2e)', () => {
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

  async function createMessages(channelId: string, senderId: string, count: number, base: Date) {
    const rows: string[] = [];
    for (let i = 1; i <= count; i++) {
      const created = await prisma.message.create({
        data: {
          channelId,
          senderId,
          content: `m${i}`,
          createdAt: new Date(base.getTime() + i * 1000),
        },
        select: { id: true },
      });
      rows.push(created.id);
    }
    return rows;
  }

  describe('Auth & BOLA', () => {
    it('rejects unauthenticated request with 401', async () => {
      const alice = await registerUser(app);
      const channel = await createChannel(app, alice);
      expectProblem(await http().get(`/channels/${channel.id}/messages`), 401, 'MISSING_TOKEN');
    });

    it('rejects non-member with 403 NOT_A_CHANNEL_MEMBER', async () => {
      const owner = await registerUser(app);
      const stranger = await registerUser(app);
      const channel = await createChannel(app, owner);
      expectProblem(await http().get(`/channels/${channel.id}/messages`).set(bearer(stranger)), 403, 'NOT_A_CHANNEL_MEMBER');
    });

    it('rejects malformed channelId with 400 INVALID_CHANNEL_ID', async () => {
      const alice = await registerUser(app);
      expectProblem(await http().get('/channels/not-a-uuid/messages').set(bearer(alice)), 400, 'INVALID_CHANNEL_ID');
    });
  });

  it('empty channel returns empty page', async () => {
    const alice = await registerUser(app);
    const channel = await createChannel(app, alice);
    const res = await http().get(`/channels/${channel.id}/messages`).set(bearer(alice));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      items: [],
      hasMore: false,
      nextCursor: null,
      newestCursor: null,
    });
  });
  it('initial load and bidirectional before/after pagination', async () => {
    const alice = await registerUser(app);
    const channel = await createChannel(app, alice);
    const base = new Date('2026-12-14T07:00:00.000000Z');
    const ids = await createMessages(channel.id, alice.id, 7, base);
    // ids[0] = m1 (oldest) ... ids[6] = m7 (newest)

    const page1 = await http()
      .get(`/channels/${channel.id}/messages?limit=3`)
      .set(bearer(alice));
    expect(page1.status).toBe(200);
    const p1 = page1.body as { items: { id: string }[]; hasMore: boolean; nextCursor: string | null; newestCursor: string | null };
    expect(p1.items.map((x) => x.id)).toEqual([ids[4], ids[5], ids[6]]); // m5, m6, m7
    expect(p1.hasMore).toBe(true);
    expect(p1.nextCursor).not.toBeNull();
    expect(p1.newestCursor).not.toBeNull();

    const page2 = await http()
      .get(`/channels/${channel.id}/messages?before=${encodeURIComponent(p1.nextCursor!)}&limit=3`)
      .set(bearer(alice));
    expect(page2.status).toBe(200);
    const p2 = page2.body as { items: { id: string }[]; hasMore: boolean; nextCursor: string | null; newestCursor: string | null };
    expect(p2.items.map((x) => x.id)).toEqual([ids[1], ids[2], ids[3]]); // m2, m3, m4
    expect(p2.hasMore).toBe(true);
    expect(p2.nextCursor).not.toBeNull();

    const page3 = await http()
      .get(`/channels/${channel.id}/messages?before=${encodeURIComponent(p2.nextCursor!)}&limit=3`)
      .set(bearer(alice));
    expect(page3.status).toBe(200);
    const p3 = page3.body as { items: { id: string }[]; hasMore: boolean; nextCursor: string | null; newestCursor: string | null };
    expect(p3.items.map((x) => x.id)).toEqual([ids[0]]); // m1
    expect(p3.hasMore).toBe(false);
    expect(p3.nextCursor).toBeNull();
    expect(p3.newestCursor).not.toBeNull();

    // Go forward from m1 (hasMore: true) -> m2, m3, m4 -> then chain nextCursor -> m5, m6, m7
    const fwd1Res = await http()
      .get(`/channels/${channel.id}/messages?after=${encodeURIComponent(p3.newestCursor!)}&limit=3`)
      .set(bearer(alice));
    expect(fwd1Res.status).toBe(200);
    const fwd1 = fwd1Res.body as { items: { id: string }[]; hasMore: boolean; nextCursor: string | null };
    expect(fwd1.items.map((x) => x.id)).toEqual([ids[1], ids[2], ids[3]]);
    expect(fwd1.hasMore).toBe(true);
    expect(fwd1.nextCursor).not.toBeNull();

    const fwd2Res = await http()
      .get(`/channels/${channel.id}/messages?after=${encodeURIComponent(fwd1.nextCursor!)}&limit=3`)
      .set(bearer(alice));
    expect(fwd2Res.status).toBe(200);
    const fwd2 = fwd2Res.body as { items: { id: string }[]; hasMore: boolean; nextCursor: string | null };
    expect(fwd2.items.map((x) => x.id)).toEqual([ids[4], ids[5], ids[6]]);
    expect(fwd2.hasMore).toBe(false);
    expect(fwd2.nextCursor).toBeNull();

    // All 7 unique, old -> new
    const all = [...p3.items, ...p2.items, ...p1.items].map((x) => x.id);
    expect(all).toEqual(ids);
    expect(new Set(all).size).toBe(7);
  });

  it('equal-timestamp tiebreaker: no missing or duplicate messages', async () => {
    const alice = await registerUser(app);
    const channel = await createChannel(app, alice);
    const base = new Date('2026-12-14T07:00:00.000000Z');
    const ids = await createMessages(channel.id, alice.id, 4, base);

    // Force all 4 messages to share the exact same created_at (only id differs).
    await prisma.$executeRaw`
      UPDATE messages
      SET created_at = '2026-12-14T07:00:00.000000Z'::timestamptz
      WHERE id IN (${ids[0]}::uuid, ${ids[1]}::uuid, ${ids[2]}::uuid, ${ids[3]}::uuid)
    `;

    const page1 = await http()
      .get(`/channels/${channel.id}/messages?limit=2`)
      .set(bearer(alice));
    expect(page1.status).toBe(200);
    const p1 = page1.body as { items: { id: string }[]; hasMore: boolean; nextCursor: string | null };
    expect(p1.items).toHaveLength(2);
    expect(p1.hasMore).toBe(true);
    expect(p1.nextCursor).not.toBeNull();

    const page2 = await http()
      .get(`/channels/${channel.id}/messages?before=${encodeURIComponent(p1.nextCursor!)}&limit=2`)
      .set(bearer(alice));
    expect(page2.status).toBe(200);
    const p2 = page2.body as { items: { id: string }[]; hasMore: boolean; newestCursor: string | null };
    expect(p2.items).toHaveLength(2);
    expect(p2.hasMore).toBe(false);
    expect(p2.newestCursor).not.toBeNull();

    // Reverse direction with after from p2's newest item must exactly recover page1.
    const forward = await http()
      .get(`/channels/${channel.id}/messages?after=${encodeURIComponent(p2.newestCursor!)}&limit=2`)
      .set(bearer(alice));
    expect(forward.status).toBe(200);
    const fwd = forward.body as { items: { id: string }[]; hasMore: boolean };
    expect(fwd.hasMore).toBe(false);
    expect(fwd.items.map((x) => x.id)).toEqual(p1.items.map((x) => x.id));

    const all = [...p2.items, ...p1.items].map((x) => x.id);
    expect(all.sort()).toEqual(ids.slice().sort());
    expect(new Set(all).size).toBe(4);
  });

  it('invalid query: before+after together and bad cursor', async () => {
    const alice = await registerUser(app);
    const channel = await createChannel(app, alice);

    expectProblem(
      await http().get(`/channels/${channel.id}/messages?before=cursor&after=cursor`).set(bearer(alice)),
      400,
      'VALIDATION_FAILED',
    );
    expectProblem(
      await http().get(`/channels/${channel.id}/messages?before=not-a-valid-cursor`).set(bearer(alice)),
      400,
      'INVALID_CURSOR',
    );
  });

  describe('GET /messages/:messageId/context', () => {
    it('context at m5 returns surrounding messages with cursors', async () => {
      const alice = await registerUser(app);
      const channel = await createChannel(app, alice);
      const base = new Date('2026-12-14T07:00:00.000000Z');
      const ids = await createMessages(channel.id, alice.id, 9, base); // m1..m9

      const res = await http()
        .get(`/messages/${ids[4]}/context?limit=4`)
        .set(bearer(alice));
      expect(res.status).toBe(200);
      const body = res.body as {
        targetId: string;
        items: { id: string }[];
        hasOlder: boolean;
        hasNewer: boolean;
        olderCursor: string | null;
        newerCursor: string | null;
      };
      expect(body.targetId).toBe(ids[4]);
      expect(body.items.map((x) => x.id)).toEqual([ids[2], ids[3], ids[4], ids[5], ids[6]]);
      expect(body.hasOlder).toBe(true);
      expect(body.hasNewer).toBe(true);
      expect(body.olderCursor).not.toBeNull();
      expect(body.newerCursor).not.toBeNull();

      // Cursors are chainable via list endpoints.
      const olderPage = await http()
        .get(`/channels/${channel.id}/messages?before=${encodeURIComponent(body.olderCursor!)}&limit=3`)
        .set(bearer(alice));
      expect(olderPage.status).toBe(200);
      expect((olderPage.body as { items: { id: string }[]; hasMore: boolean }).items.map((x) => x.id)).toEqual([ids[0], ids[1]]);
      expect((olderPage.body as { hasMore: boolean }).hasMore).toBe(false);

      const newerPage = await http()
        .get(`/channels/${channel.id}/messages?after=${encodeURIComponent(body.newerCursor!)}&limit=3`)
        .set(bearer(alice));
      expect(newerPage.status).toBe(200);
      expect((newerPage.body as { items: { id: string }[]; hasMore: boolean }).items.map((x) => x.id)).toEqual([ids[7], ids[8]]);
      expect((newerPage.body as { hasMore: boolean }).hasMore).toBe(false);
    });

    it('context at boundaries: m1 has no older, m9 has no newer', async () => {
      const alice = await registerUser(app);
      const channel = await createChannel(app, alice);
      const base = new Date('2026-12-14T07:00:00.000000Z');
      const ids = await createMessages(channel.id, alice.id, 9, base);

      const first = await http().get(`/messages/${ids[0]}/context?limit=4`).set(bearer(alice));
      expect(first.status).toBe(200);
      const b1 = first.body as { hasOlder: boolean; olderCursor: string | null };
      expect(b1.hasOlder).toBe(false);
      expect(b1.olderCursor).toBeNull();

      const last = await http().get(`/messages/${ids[8]}/context?limit=4`).set(bearer(alice));
      expect(last.status).toBe(200);
      const b9 = last.body as { hasNewer: boolean; newerCursor: string | null };
      expect(b9.hasNewer).toBe(false);
      expect(b9.newerCursor).toBeNull();
    });

    it('anti-enumeration & BOLA: non-member, nonexistent, deleted -> 403 NOT_A_CHANNEL_MEMBER; bad UUID -> 400', async () => {
      const owner = await registerUser(app);
      const stranger = await registerUser(app);
      const channel = await createChannel(app, owner);
      const base = new Date('2026-12-14T07:00:00.000000Z');
      const ids = await createMessages(channel.id, owner.id, 1, base);

      // Non-member
      expectProblem(await http().get(`/messages/${ids[0]}/context`).set(bearer(stranger)), 403, 'NOT_A_CHANNEL_MEMBER');
      // Nonexistent messageId
      expectProblem(await http().get('/messages/00000000-0000-4000-8000-000000000000/context').set(bearer(owner)), 403, 'NOT_A_CHANNEL_MEMBER');
      // Soft-deleted message
      await prisma.message.update({ where: { id: ids[0] }, data: { deletedAt: new Date() } });
      expectProblem(await http().get(`/messages/${ids[0]}/context`).set(bearer(owner)), 403, 'NOT_A_CHANNEL_MEMBER');
      // Soft-deleted channel
      const channel2 = await createChannel(app, owner);
      const c2Msgs = await createMessages(channel2.id, owner.id, 1, base);
      await prisma.channel.update({ where: { id: channel2.id }, data: { deletedAt: new Date() } });
      expectProblem(await http().get(`/messages/${c2Msgs[0]}/context`).set(bearer(owner)), 403, 'NOT_A_CHANNEL_MEMBER');
      // Not a UUID
      expectProblem(await http().get('/messages/not-a-uuid/context').set(bearer(owner)), 400, 'VALIDATION_FAILED');
    });
  });

});

