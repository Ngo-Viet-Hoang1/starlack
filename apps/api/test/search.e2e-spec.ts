import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ChannelDetail } from '../src/modules/channels/channels.types.js';
import type { SearchMessagesPage } from '../src/modules/search/search.types.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './app.js';
import { bearer, createChannel, expectProblem, registerUser, type TestUser } from './chat-helpers.js';
import { truncateAll } from './db.js';

const NONEXISTENT_UUID = '00000000-0000-4000-8000-000000000000';

type SearchQuery = Record<string, string | number>;

describe('search (e2e)', () => {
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

  function searchReq(user: TestUser, query: SearchQuery): request.Test {
    return http().get('/search').query(query).set(bearer(user));
  }

  async function search(user: TestUser, query: SearchQuery): Promise<SearchMessagesPage> {
    const response = await searchReq(user, query);
    expect(response.status).toBe(200);
    return response.body as SearchMessagesPage;
  }

  async function sendMessage(sender: TestUser, channelId: string, content: string): Promise<string> {
    const response = await http()
      .post(`/channels/${channelId}/messages`)
      .set(bearer(sender))
      .send({ content });
    expect(response.status).toBe(201);
    return (response.body as { id: string }).id;
  }

  async function seedMessage(channelId: string, senderId: string, content: string, createdAt: Date): Promise<string> {
    const { id } = await prisma.message.create({
      data: { channelId, senderId, content, createdAt },
      select: { id: true },
    });
    return id;
  }

  it('rejects unauthenticated request with 401 MISSING_TOKEN', async () => {
    expectProblem(await http().get('/search?q=hello'), 401, 'MISSING_TOKEN');
  });

  const badQueries: Array<[string, SearchQuery, string]> = [
    ['missing q', {}, 'VALIDATION_FAILED'],
    ['q shorter than 2 chars', { q: 'a' }, 'VALIDATION_FAILED'],
    ['channelId not a uuid', { q: 'hello', channelId: 'nope' }, 'VALIDATION_FAILED'],
    ['limit above 50', { q: 'hello', limit: 51 }, 'VALIDATION_FAILED'],
    ['malformed cursor', { q: 'hello', before: 'not-a-valid-cursor' }, 'INVALID_CURSOR'],
  ];

  it.each(badQueries)('rejects %s with 400', async (_label, query, errorCode) => {
    const alice = await registerUser(app);
    expectProblem(await searchReq(alice, query), 400, errorCode);
  });

  it('is case-insensitive and never leaks channels the user is not in', async () => {
    const alice = await registerUser(app, { displayName: 'Alice' });
    const bob = await registerUser(app, { displayName: 'Bob' });
    const channelA = await createChannel(app, alice, {
      name: 'channel-a',
      type: 'PUBLIC',
    });
    const channelB = await createChannel(app, bob, {
      name: 'channel-b',
      type: 'PUBLIC',
    });

    const hitId = await sendMessage(alice, channelA.id, 'DeployProduction is ready');
    await sendMessage(bob, channelB.id, 'DeployProduction secret plan');

    const page = await search(alice, { q: 'deployproduction' });

    expect(page.hasMore).toBe(false);
    expect(page.nextCursor).toBeNull();
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      id: hitId,
      channelId: channelA.id,
      channelName: channelA.name,
      channelType: 'PUBLIC',
      sender: { id: alice.id, displayName: 'Alice' },
      content: 'DeployProduction is ready',
    });
    expect(page.items[0]?.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('narrows by channelId and returns uniform 403 for inaccessible channels', async () => {
    const alice = await registerUser(app);
    const bob = await registerUser(app);
    const channelA = await createChannel(app, alice, { name: 'roadmap-a' });
    const channelC = await createChannel(app, alice, { name: 'roadmap-c' });
    const channelB = await createChannel(app, bob, { name: 'roadmap-b' });

    await sendMessage(alice, channelA.id, 'roadmap for channel a');
    await sendMessage(alice, channelC.id, 'roadmap for channel c');
    await sendMessage(bob, channelB.id, 'roadmap for channel b');

    const filtered = await search(alice, { q: 'roadmap', channelId: channelA.id });
    expect(filtered.items).toHaveLength(1);
    expect(filtered.items[0]?.channelId).toBe(channelA.id);

    const forbidden = { q: 'roadmap' };
    expectProblem(
      await searchReq(alice, { ...forbidden, channelId: channelB.id }),
      403,
      'NOT_A_CHANNEL_MEMBER',
    );
    expectProblem(
      await searchReq(alice, { ...forbidden, channelId: NONEXISTENT_UUID }),
      403,
      'NOT_A_CHANNEL_MEMBER',
    );

    const deleted = await createChannel(app, alice, { name: 'roadmap-gone' });
    await sendMessage(alice, deleted.id, 'roadmap in a deleted channel');
    await prisma.channel.update({
      where: { id: deleted.id },
      data: { deletedAt: new Date() },
    });
    expectProblem(
      await searchReq(alice, { ...forbidden, channelId: deleted.id }),
      403,
      'NOT_A_CHANNEL_MEMBER',
    );
  });

  it('returns DM hits with null name and hides soft-deleted messages and channels', async () => {
    const alice = await registerUser(app);
    const bob = await registerUser(app);

    const dmResponse = await http().post('/channels/dm').set(bearer(alice)).send({ userId: bob.id });
    expect(dmResponse.status).toBe(200);
    const dm = dmResponse.body as ChannelDetail;
    await sendMessage(alice, dm.id, 'secret dm note');

    const dmPage = await search(alice, { q: 'secret dm' });
    expect(dmPage.items).toHaveLength(1);
    expect(dmPage.items[0]).toMatchObject({
      channelId: dm.id,
      channelName: null,
      channelType: 'DM',
      content: 'secret dm note',
    });

    const live = await createChannel(app, alice, { name: 'obsolete-live' });
    await sendMessage(alice, live.id, 'obsolete live note');

    const withMessage = await createChannel(app, alice, { name: 'obsolete-msg' });
    const deletedMessageId = await sendMessage(alice, withMessage.id, 'obsolete gone note');
    await prisma.message.update({
      where: { id: deletedMessageId },
      data: { deletedAt: new Date() },
    });

    const deletedChannel = await createChannel(app, alice, { name: 'obsolete-ch' });
    await sendMessage(alice, deletedChannel.id, 'obsolete channel note');
    await prisma.channel.update({
      where: { id: deletedChannel.id },
      data: { deletedAt: new Date() },
    });

    const page = await search(alice, { q: 'obsolete' });
    expect(page.items.map((item) => item.content)).toEqual(['obsolete live note']);
  });

  it('escapes LIKE wildcards so % and _ match literally', async () => {
    const alice = await registerUser(app);
    const channel = await createChannel(app, alice);

    await sendMessage(alice, channel.id, 'discount 100% today');
    await sendMessage(alice, channel.id, 'discount 1000 today');
    await sendMessage(alice, channel.id, 'foo_bar');
    await sendMessage(alice, channel.id, 'fooXbar');

    const percent = await search(alice, { q: '100%' });
    expect(percent.items.map((item) => item.content)).toEqual(['discount 100% today']);

    const underscore = await search(alice, { q: 'foo_bar' });
    expect(underscore.items.map((item) => item.content)).toEqual(['foo_bar']);
  });

  it('paginates newest to oldest with a keyset cursor and id tiebreaker', async () => {
    const alice = await registerUser(app);
    const channel = await createChannel(app, alice);
    const base = new Date('2026-12-14T07:00:00.000000Z');
    const at = (seconds: number) => new Date(base.getTime() + seconds * 1000);

    const m1 = await seedMessage(channel.id, alice.id, 'release one', at(1));
    const m2 = await seedMessage(channel.id, alice.id, 'release two', at(2));
    const m3 = await seedMessage(channel.id, alice.id, 'release three', at(3));
    const m4 = await seedMessage(channel.id, alice.id, 'release four', at(4));
    const m5 = await seedMessage(channel.id, alice.id, 'release five', at(5));

    // Force an equal created_at tie between m3 and m4; id DESC breaks it.
    await prisma.$executeRaw`
      UPDATE messages
      SET created_at = ${at(3)}
      WHERE id IN (${m3}::uuid, ${m4}::uuid)
    `;

    const tieFirst = m3 > m4 ? m3 : m4;
    const tieSecond = m3 > m4 ? m4 : m3;

    const page1 = await search(alice, { q: 'release', limit: 2 });
    expect(page1.items.map((item) => item.id)).toEqual([m5, tieFirst]);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = await search(alice, {
      q: 'release',
      limit: 2,
      before: page1.nextCursor ?? '',
    });
    expect(page2.items.map((item) => item.id)).toEqual([tieSecond, m2]);
    expect(page2.hasMore).toBe(true);
    expect(page2.nextCursor).not.toBeNull();

    const page3 = await search(alice, {
      q: 'release',
      limit: 2,
      before: page2.nextCursor ?? '',
    });
    expect(page3.items.map((item) => item.id)).toEqual([m1]);
    expect(page3.hasMore).toBe(false);
    expect(page3.nextCursor).toBeNull();

    const all = [...page1.items, ...page2.items, ...page3.items].map((item) => item.id);
    expect(all).toEqual([m5, tieFirst, tieSecond, m2, m1]);
    expect(new Set(all).size).toBe(5);
  });

  it('uses the messages_content_trgm_idx GIN index for ILIKE search', async () => {
    const alice = await registerUser(app);
    const channel = await createChannel(app, alice);
    await sendMessage(alice, channel.id, 'DeployProduction is ready');

    // Same predicate the service sends: the partial index condition plus ILIKE/ESCAPE.
    // A seq scan is the only other access path on this tiny fixture, so turning it off
    // proves the planner can answer the search from messages_content_trgm_idx.
    const plan = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL enable_seqscan = off`;
      return tx.$queryRaw<Array<{ 'QUERY PLAN': unknown }>>`
        EXPLAIN (FORMAT JSON)
        SELECT m.id
        FROM messages m
        WHERE m.deleted_at IS NULL
          AND m.content ILIKE ${'%deployproduction%'} ESCAPE '\\'
        LIMIT 21
      `;
    });

    expect(JSON.stringify(plan)).toContain('messages_content_trgm_idx');
  });
});
