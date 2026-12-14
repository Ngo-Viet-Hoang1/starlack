import { INestApplication } from '@nestjs/common';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ChannelRole,
  ChannelType,
  Prisma,
} from '../src/generated/prisma/client.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './app.js';
import { truncateAll } from './db.js';

interface PgExtensionRow {
  extname: string;
}

interface PgIndexRow {
  indexname: string;
  indexdef: string;
}

async function expectUniqueViolation(promise: Promise<unknown>): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
  if (caught instanceof Prisma.PrismaClientKnownRequestError) {
    expect(caught.code).toBe('P2002');
  }
}

describe('chat schema invariants (e2e)', () => {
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

  const createUser = (suffix: string) =>
    prisma.user.create({
      data: {
        email: `user-${suffix}@example.com`,
        passwordHash: 'test-hash',
        displayName: `User ${suffix}`,
      },
    });

  const createPublicChannel = (createdById: string, name = 'general') =>
    prisma.channel.create({
      data: {
        type: ChannelType.PUBLIC,
        name,
        dmKey: null,
        createdById,
      },
    });

  describe('extension & indexes', () => {
    it('enables pg_trgm extension and creates expected Postgres indexes', async () => {
      const extensions = await prisma.$queryRaw<PgExtensionRow[]>`
        SELECT extname
        FROM pg_extension
        WHERE extname = 'pg_trgm'
      `;
      expect(extensions.map((row) => row.extname)).toEqual(['pg_trgm']);

      const indexes = await prisma.$queryRaw<PgIndexRow[]>`
        SELECT indexname, indexdef
        FROM pg_indexes
        WHERE schemaname = 'public'
          AND indexname IN (
            'messages_content_trgm_idx',
            'messages_channel_created_at_id_idx',
            'messages_parent_message_id_idx',
            'channel_members_user_id_idx',
            'channel_members_single_owner_idx'
          )
      `;

      const byName = new Map(indexes.map((row) => [row.indexname, row.indexdef]));

      const trgmDef = byName.get('messages_content_trgm_idx');
      expect(trgmDef).toBeDefined();
      expect(trgmDef).toMatch(/\bgin\b/i);
      expect(trgmDef).toContain('gin_trgm_ops');
      expect(trgmDef).toContain('deleted_at IS NULL');

      const keysetDef = byName.get('messages_channel_created_at_id_idx');
      expect(keysetDef).toBeDefined();
      expect(keysetDef).toMatch(
        /\(channel_id,\s*created_at DESC,\s*id DESC\)/i,
      );

      expect(byName.get('messages_parent_message_id_idx')).toContain(
        '(parent_message_id)',
      );
      expect(byName.get('channel_members_user_id_idx')).toContain('(user_id)');

      const singleOwnerDef = byName.get('channel_members_single_owner_idx');
      expect(singleOwnerDef).toBeDefined();
      expect(singleOwnerDef).toContain('UNIQUE');
      expect(singleOwnerDef).toContain('(channel_id)');
      expect(singleOwnerDef).toMatch(/role\s*=\s*'owner'(?:::channel_role)?/);
    });
  });

  describe('channels_named_channel_check', () => {
    it('allows PUBLIC and PRIVATE channels with valid names and null dmKey', async () => {
      const user = await createUser('named-ok');

      const publicChannel = await prisma.channel.create({
        data: {
          type: ChannelType.PUBLIC,
          name: 'general',
          dmKey: null,
          createdById: user.id,
        },
      });

      const privateChannel = await prisma.channel.create({
        data: {
          type: ChannelType.PRIVATE,
          name: 'ops-private',
          dmKey: null,
          createdById: user.id,
        },
      });

      expect(publicChannel.name).toBe('general');
      expect(publicChannel.dmKey).toBeNull();
      expect(privateChannel.name).toBe('ops-private');
      expect(privateChannel.dmKey).toBeNull();
    });

    it.each([
      ['PUBLIC null name', ChannelType.PUBLIC, { name: null, dmKey: null }],
      ['PUBLIC 1-char name', ChannelType.PUBLIC, { name: 'a', dmKey: null }],
      ['PUBLIC padded 1-char name', ChannelType.PUBLIC, { name: ' a ', dmKey: null }],
      ['PUBLIC blank name', ChannelType.PUBLIC, { name: '   ', dmKey: null }],
      ['PUBLIC non-null dmKey', ChannelType.PUBLIC, { name: 'general', dmKey: 'u1:u2' }],
      ['PRIVATE null name', ChannelType.PRIVATE, { name: null, dmKey: null }],
      ['PRIVATE non-null dmKey', ChannelType.PRIVATE, { name: 'ops', dmKey: 'u1:u2' }],
    ])(
      'rejects %s via channels_named_channel_check',
      async (_label, type, overrides) => {
        const user = await createUser('named-bad');

        await expect(
          prisma.channel.create({
            data: {
              type,
              createdById: user.id,
              ...overrides,
            },
          }),
        ).rejects.toThrow(/channels_named_channel_check/);
      },
    );

    it('accepts exact 2-char trimmed name and rejects >100-char name', async () => {
      const user = await createUser('named-bounds');

      const minChannel = await prisma.channel.create({
        data: {
          type: ChannelType.PUBLIC,
          name: 'ab',
          dmKey: null,
          createdById: user.id,
        },
      });
      expect(minChannel.name).toBe('ab');

      await expect(
        prisma.channel.create({
          data: {
            type: ChannelType.PUBLIC,
            name: 'x'.repeat(101),
            dmKey: null,
            createdById: user.id,
          },
        }),
      ).rejects.toThrow();
    });
  });

  describe('channels_dm_shape_check & dm_key uniqueness', () => {
    it('allows DM channel with null name and non-null dmKey', async () => {
      const u1 = await createUser('dm-1');
      const u2 = await createUser('dm-2');
      const dmKey = `${u1.id}:${u2.id}`;

      const dm = await prisma.channel.create({
        data: {
          type: ChannelType.DM,
          name: null,
          dmKey,
          createdById: u1.id,
        },
      });

      expect(dm.type).toBe(ChannelType.DM);
      expect(dm.name).toBeNull();
      expect(dm.dmKey).toBe(dmKey);
    });

    it.each([
      ['non-null name', { name: 'dm-room', dmKey: 'u1:u2' }],
      ['null dmKey', { name: null, dmKey: null }],
    ])(
      'rejects DM channel with %s via channels_dm_shape_check',
      async (_label, overrides) => {
        const user = await createUser('dm-bad');

        await expect(
          prisma.channel.create({
            data: {
              type: ChannelType.DM,
              createdById: user.id,
              ...overrides,
            },
          }),
        ).rejects.toThrow(/channels_dm_shape_check/);
      },
    );

    it('rejects duplicate dmKey with P2002', async () => {
      const u1 = await createUser('dm-dup-1');
      const u2 = await createUser('dm-dup-2');
      const dmKey = `${u1.id}:${u2.id}`;

      await prisma.channel.create({
        data: {
          type: ChannelType.DM,
          name: null,
          dmKey,
          createdById: u1.id,
        },
      });

      await expectUniqueViolation(
        prisma.channel.create({
          data: {
            type: ChannelType.DM,
            name: null,
            dmKey,
            createdById: u2.id,
          },
        }),
      );
    });
  });

  describe('channel_members_single_owner_idx & composite PK', () => {
    it('allows one OWNER, one ADMIN, and one MEMBER in the same channel', async () => {
      const owner = await createUser('owner');
      const admin = await createUser('admin');
      const member = await createUser('member');
      const channel = await createPublicChannel(owner.id);

      await prisma.channelMember.createMany({
        data: [
          { channelId: channel.id, userId: owner.id, role: ChannelRole.OWNER },
          { channelId: channel.id, userId: admin.id, role: ChannelRole.ADMIN },
          {
            channelId: channel.id,
            userId: member.id,
            role: ChannelRole.MEMBER,
          },
        ],
      });

      const members = await prisma.channelMember.findMany({
        where: { channelId: channel.id },
      });
      expect(members).toHaveLength(3);
    });

    it('rejects adding a second OWNER in the same channel with P2002', async () => {
      const owner1 = await createUser('owner-1');
      const owner2 = await createUser('owner-2');
      const channel = await createPublicChannel(owner1.id);

      await prisma.channelMember.create({
        data: {
          channelId: channel.id,
          userId: owner1.id,
          role: ChannelRole.OWNER,
        },
      });

      await expectUniqueViolation(
        prisma.channelMember.create({
          data: {
            channelId: channel.id,
            userId: owner2.id,
            role: ChannelRole.OWNER,
          },
        }),
      );
    });

    it('allows multiple ADMINs and MEMBERs in the same channel and lets one user own two channels', async () => {
      const owner = await createUser('multi-owner');
      const admin1 = await createUser('multi-admin-1');
      const admin2 = await createUser('multi-admin-2');
      const member1 = await createUser('multi-member-1');
      const member2 = await createUser('multi-member-2');
      const channel1 = await createPublicChannel(owner.id, 'ch-1');
      const channel2 = await createPublicChannel(owner.id, 'ch-2');

      await prisma.channelMember.createMany({
        data: [
          { channelId: channel1.id, userId: owner.id, role: ChannelRole.OWNER },
          { channelId: channel1.id, userId: admin1.id, role: ChannelRole.ADMIN },
          { channelId: channel1.id, userId: admin2.id, role: ChannelRole.ADMIN },
          { channelId: channel1.id, userId: member1.id, role: ChannelRole.MEMBER },
          { channelId: channel1.id, userId: member2.id, role: ChannelRole.MEMBER },
          { channelId: channel2.id, userId: owner.id, role: ChannelRole.OWNER },
        ],
      });

      expect(
        await prisma.channelMember.count({ where: { channelId: channel1.id } }),
      ).toBe(5);
      expect(
        await prisma.channelMember.count({
          where: { userId: owner.id, role: ChannelRole.OWNER },
        }),
      ).toBe(2);
    });

    it('rejects promoting a second member to OWNER via UPDATE with P2002', async () => {
      const owner = await createUser('upd-owner');
      const member = await createUser('upd-member');
      const channel = await createPublicChannel(owner.id);

      await prisma.channelMember.createMany({
        data: [
          { channelId: channel.id, userId: owner.id, role: ChannelRole.OWNER },
          { channelId: channel.id, userId: member.id, role: ChannelRole.MEMBER },
        ],
      });

      await expectUniqueViolation(
        prisma.channelMember.update({
          where: {
            channelId_userId: { channelId: channel.id, userId: member.id },
          },
          data: { role: ChannelRole.OWNER },
        }),
      );
    });

    it('rejects adding the same (channelId, userId) twice with P2002', async () => {
      const user = await createUser('dup-member');
      const channel = await createPublicChannel(user.id);

      await prisma.channelMember.create({
        data: {
          channelId: channel.id,
          userId: user.id,
          role: ChannelRole.MEMBER,
        },
      });

      await expectUniqueViolation(
        prisma.channelMember.create({
          data: {
            channelId: channel.id,
            userId: user.id,
            role: ChannelRole.ADMIN,
          },
        }),
      );
    });
  });

  describe('message constraints', () => {
    it('rejects duplicate (senderId, clientMessageId) when non-null with P2002', async () => {
      const sender = await createUser('msg-dup');
      const channel = await createPublicChannel(sender.id);

      await prisma.message.create({
        data: {
          channelId: channel.id,
          senderId: sender.id,
          content: 'first message',
          clientMessageId: 'client-msg-1',
        },
      });

      await expectUniqueViolation(
        prisma.message.create({
          data: {
            channelId: channel.id,
            senderId: sender.id,
            content: 'duplicate message',
            clientMessageId: 'client-msg-1',
          },
        }),
      );
    });

    it('allows the same sender to have multiple messages with null clientMessageId', async () => {
      const sender = await createUser('msg-nulls');
      const channel = await createPublicChannel(sender.id);

      const m1 = await prisma.message.create({
        data: {
          channelId: channel.id,
          senderId: sender.id,
          content: 'first null id',
          clientMessageId: null,
        },
      });

      const m2 = await prisma.message.create({
        data: {
          channelId: channel.id,
          senderId: sender.id,
          content: 'second null id',
          clientMessageId: null,
        },
      });

      expect(m1.id).not.toBe(m2.id);
    });

    it('allows two different senders to reuse the same clientMessageId', async () => {
      const sender1 = await createUser('msg-s1');
      const sender2 = await createUser('msg-s2');
      const channel = await createPublicChannel(sender1.id);

      const m1 = await prisma.message.create({
        data: {
          channelId: channel.id,
          senderId: sender1.id,
          content: 'from sender 1',
          clientMessageId: 'shared-client-id',
        },
      });

      const m2 = await prisma.message.create({
        data: {
          channelId: channel.id,
          senderId: sender2.id,
          content: 'from sender 2',
          clientMessageId: 'shared-client-id',
        },
      });

      expect(m1.clientMessageId).toBe('shared-client-id');
      expect(m2.clientMessageId).toBe('shared-client-id');
    });

    it.each([
      ['empty string', ''],
      ['spaces only', '   '],
    ])('rejects %s content via messages_content_not_blank_check', async (_label, content) => {
      const sender = await createUser('msg-blank');
      const channel = await createPublicChannel(sender.id);

      await expect(
        prisma.message.create({
          data: {
            channelId: channel.id,
            senderId: sender.id,
            content,
          },
        }),
      ).rejects.toThrow(/messages_content_not_blank_check/);
    });

    it('enforces ON DELETE RESTRICT on channels.createdById and ON DELETE CASCADE on channel deletion', async () => {
      const creator = await createUser('fk-creator');
      const channel = await createPublicChannel(creator.id);

      await prisma.channelMember.create({
        data: {
          channelId: channel.id,
          userId: creator.id,
          role: ChannelRole.OWNER,
        },
      });
      await prisma.message.create({
        data: {
          channelId: channel.id,
          senderId: creator.id,
          content: 'cascade check',
        },
      });

      await expect(
        prisma.user.delete({ where: { id: creator.id } }),
      ).rejects.toThrow();

      await prisma.channel.delete({ where: { id: channel.id } });
      expect(
        await prisma.channelMember.count({ where: { channelId: channel.id } }),
      ).toBe(0);
      expect(
        await prisma.message.count({ where: { channelId: channel.id } }),
      ).toBe(0);
    });

    it('links reply parentMessageId and sets it to null when parent is deleted', async () => {
      const sender = await createUser('msg-reply');
      const channel = await createPublicChannel(sender.id);

      const parent = await prisma.message.create({
        data: {
          channelId: channel.id,
          senderId: sender.id,
          content: 'parent message',
        },
      });

      const reply = await prisma.message.create({
        data: {
          channelId: channel.id,
          senderId: sender.id,
          content: 'reply message',
          parentMessageId: parent.id,
        },
      });

      expect(reply.parentMessageId).toBe(parent.id);

      await prisma.message.delete({ where: { id: parent.id } });

      const updatedReply = await prisma.message.findUniqueOrThrow({
        where: { id: reply.id },
      });
      expect(updatedReply.parentMessageId).toBeNull();
    });
  });
});
