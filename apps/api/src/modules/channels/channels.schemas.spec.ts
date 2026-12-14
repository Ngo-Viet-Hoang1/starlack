import { describe, expect, it } from 'vitest';
import {
  addMembersSchema,
  createChannelSchema,
  directChannelSchema,
  markReadSchema,
  transferOwnershipSchema,
  updateChannelSchema,
  updateMemberRoleSchema,
} from './channels.schemas.js';

const UUID_1 = '11111111-1111-4111-8111-111111111111';
const UUID_2 = '22222222-2222-4222-8222-222222222222';

function makeUuids(count: number): string[] {
  return Array.from({ length: count }, (_, i) => {
    const suffix = i.toString(16).padStart(12, '0');
    return `11111111-1111-4111-8111-${suffix}`;
  });
}

describe('createChannelSchema', () => {
  it('defaults type to PUBLIC and memberIds to [] when omitted', () => {
    expect(createChannelSchema.parse({ name: 'general' })).toEqual({
      type: 'PUBLIC',
      name: 'general',
      memberIds: [],
    });
  });

  it.each([
    ['PUBLIC', true],
    ['PRIVATE', true],
    ['DM', false],
    ['SECRET', false],
    [123, false],
  ] as const)('type %j -> accepted: %s', (type, ok) => {
    expect(
      createChannelSchema.safeParse({ type, name: 'general' }).success,
    ).toBe(ok);
  });

  it('trims name and description', () => {
    expect(
      createChannelSchema.parse({
        name: '  general  ',
        description: '  Team updates  ',
      }),
    ).toEqual({
      type: 'PUBLIC',
      name: 'general',
      description: 'Team updates',
      memberIds: [],
    });
  });

  describe('name length and blank handling', () => {
    it.each([
      ['2 chars', 'ab', true],
      ['100 chars', 'x'.repeat(100), true],
      ['1 char', 'a', false],
      ['blank spaces', '   ', false],
      ['101 chars', 'x'.repeat(101), false],
    ])('%s', (_label, name, ok) => {
      expect(createChannelSchema.safeParse({ name }).success).toBe(ok);
    });
  });

  it('rejects unknown keys', () => {
    expect(
      createChannelSchema.safeParse({ name: 'general', extra: true }).success,
    ).toBe(false);
  });

  it('rejects invalid UUID in memberIds', () => {
    expect(
      createChannelSchema.safeParse({
        name: 'general',
        memberIds: [UUID_1, 'not-a-uuid'],
      }).success,
    ).toBe(false);
  });

  it('accepts 50 memberIds and rejects >50 memberIds', () => {
    expect(
      createChannelSchema.safeParse({
        name: 'general',
        memberIds: makeUuids(50),
      }).success,
    ).toBe(true);

    expect(
      createChannelSchema.safeParse({
        name: 'general',
        memberIds: makeUuids(51),
      }).success,
    ).toBe(false);
  });
});

describe('directChannelSchema', () => {
  it('accepts a valid UUID userId', () => {
    expect(directChannelSchema.parse({ userId: UUID_1 })).toEqual({
      userId: UUID_1,
    });
  });

  it.each([
    ['missing userId', {}],
    ['invalid UUID', { userId: 'not-a-uuid' }],
    ['unknown key', { userId: UUID_1, extra: true }],
  ])('rejects %s', (_label, input) => {
    expect(directChannelSchema.safeParse(input).success).toBe(false);
  });
});

describe('updateChannelSchema', () => {
  it.each([
    ['name only', { name: '  renamed  ' }, { name: 'renamed' }],
    [
      'description only',
      { description: '  new topic  ' },
      { description: 'new topic' },
    ],
    ['description null', { description: null }, { description: null }],
    [
      'both name and description',
      { name: 'renamed', description: 'topic' },
      { name: 'renamed', description: 'topic' },
    ],
  ])('accepts %s', (_label, input, expected) => {
    expect(updateChannelSchema.parse(input)).toEqual(expected);
  });

  it('rejects empty {}', () => {
    expect(updateChannelSchema.safeParse({}).success).toBe(false);
  });

  it('rejects unknown keys', () => {
    expect(
      updateChannelSchema.safeParse({ name: 'renamed', extra: 1 }).success,
    ).toBe(false);
  });
});

describe('addMembersSchema', () => {
  it('accepts 1..50 valid UUIDs', () => {
    expect(addMembersSchema.parse({ userIds: [UUID_1, UUID_2] })).toEqual({
      userIds: [UUID_1, UUID_2],
    });
    expect(
      addMembersSchema.safeParse({ userIds: makeUuids(50) }).success,
    ).toBe(true);
  });

  it.each([
    ['empty array', { userIds: [] }],
    ['>50 UUIDs', { userIds: makeUuids(51) }],
    ['invalid UUID', { userIds: ['bad-uuid'] }],
    ['unknown key', { userIds: [UUID_1], extra: true }],
  ])('rejects %s', (_label, input) => {
    expect(addMembersSchema.safeParse(input).success).toBe(false);
  });
});

describe('updateMemberRoleSchema', () => {
  it.each(['ADMIN', 'MEMBER'] as const)('accepts %s', (role) => {
    expect(updateMemberRoleSchema.parse({ role })).toEqual({ role });
  });

  it.each([
    ['OWNER', { role: 'OWNER' }],
    ['invalid role', { role: 'GUEST' }],
    ['unknown key', { role: 'ADMIN', extra: true }],
  ])('rejects %s', (_label, input) => {
    expect(updateMemberRoleSchema.safeParse(input).success).toBe(false);
  });
});

describe('transferOwnershipSchema', () => {
  it('accepts a valid UUID userId', () => {
    expect(transferOwnershipSchema.parse({ userId: UUID_1 })).toEqual({
      userId: UUID_1,
    });
  });

  it.each([
    ['missing userId', {}],
    ['invalid UUID', { userId: 'invalid' }],
    ['unknown key', { userId: UUID_1, extra: true }],
  ])('rejects %s', (_label, input) => {
    expect(transferOwnershipSchema.safeParse(input).success).toBe(false);
  });
});

describe('markReadSchema', () => {
  it('accepts undefined (defaulting to {})', () => {
    expect(markReadSchema.parse(undefined)).toEqual({});
  });

  it('accepts {}', () => {
    expect(markReadSchema.parse({})).toEqual({});
  });

  it('accepts { lastReadMessageId: validUuid }', () => {
    expect(markReadSchema.parse({ lastReadMessageId: UUID_1 })).toEqual({
      lastReadMessageId: UUID_1,
    });
  });

  it.each([
    ['invalid UUID', { lastReadMessageId: 'not-a-uuid' }],
    ['unknown key', { lastReadMessageId: UUID_1, extra: true }],
    ['unknown key only', { extra: true }],
  ])('rejects %s', (_label, input) => {
    expect(markReadSchema.safeParse(input).success).toBe(false);
  });
});
