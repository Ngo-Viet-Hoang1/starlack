import { describe, expect, it } from 'vitest';
import { syncPayloadSchema, typingPayloadSchema } from './realtime.schemas.js';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';

describe('typingPayloadSchema', () => {
  it('accepts a valid channelId UUID', () => {
    expect(typingPayloadSchema.parse({ channelId: UUID_A })).toEqual({
      channelId: UUID_A,
    });
  });

  it('rejects non-UUID channelId and unknown keys', () => {
    expect(
      typingPayloadSchema.safeParse({ channelId: 'not-a-uuid' }).success,
    ).toBe(false);
    expect(
      typingPayloadSchema.safeParse({ channelId: UUID_A, extra: true }).success,
    ).toBe(false);
  });
});

describe('syncPayloadSchema', () => {
  it('defaults limit to 50', () => {
    expect(
      syncPayloadSchema.parse({
        channels: [{ channelId: UUID_A, lastMessageId: UUID_B }],
      }),
    ).toEqual({
      channels: [{ channelId: UUID_A, lastMessageId: UUID_B }],
      limit: 50,
    });
  });

  it.each([
    ['empty channels', { channels: [] }],
    [
      '51 channels',
      {
        channels: Array.from({ length: 51 }, () => ({
          channelId: UUID_A,
          lastMessageId: UUID_B,
        })),
      },
    ],
    [
      'invalid channelId',
      { channels: [{ channelId: 'bad', lastMessageId: UUID_B }] },
    ],
    [
      'invalid lastMessageId',
      { channels: [{ channelId: UUID_A, lastMessageId: 'bad' }] },
    ],
    [
      'unknown top-level key',
      {
        channels: [{ channelId: UUID_A, lastMessageId: UUID_B }],
        extra: 1,
      },
    ],
    [
      'unknown item key',
      {
        channels: [{ channelId: UUID_A, lastMessageId: UUID_B, extra: 1 }],
      },
    ],
    [
      'limit 0',
      {
        channels: [{ channelId: UUID_A, lastMessageId: UUID_B }],
        limit: 0,
      },
    ],
    [
      'limit 101',
      {
        channels: [{ channelId: UUID_A, lastMessageId: UUID_B }],
        limit: 101,
      },
    ],
    [
      'non-integer limit',
      {
        channels: [{ channelId: UUID_A, lastMessageId: UUID_B }],
        limit: 1.5,
      },
    ],
  ])('rejects %s', (_label, payload) => {
    expect(syncPayloadSchema.safeParse(payload).success).toBe(false);
  });

  it('accepts boundary limit (1, 100) and channels count (1, 50)', () => {
    const oneChannel = [{ channelId: UUID_A, lastMessageId: UUID_B }];
    const fiftyChannels = Array.from({ length: 50 }, () => ({
      channelId: UUID_A,
      lastMessageId: UUID_B,
    }));

    expect(
      syncPayloadSchema.safeParse({ channels: oneChannel, limit: 1 }).success,
    ).toBe(true);
    expect(
      syncPayloadSchema.safeParse({ channels: fiftyChannels, limit: 100 })
        .success,
    ).toBe(true);
  });
});
