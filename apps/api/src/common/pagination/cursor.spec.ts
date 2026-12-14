import { BadRequestException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { decodeMessageCursor, encodeMessageCursor } from './cursor.js';

const UUID = '550e8400-e29b-41d4-a716-446655440000';

function expectInvalidCursor(fn: () => unknown): void {
  try {
    fn();
    throw new Error('expected decodeMessageCursor to throw');
  } catch (error) {
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as { errorCode?: string }).errorCode).toBe('INVALID_CURSOR');
    expect((error as { getStatus?: () => number }).getStatus?.()).toBe(400);
  }
}

describe('cursor', () => {
  it('round-trips a Date', () => {
    const createdAt = new Date('2026-12-14T07:00:00.123Z');
    const cursor = encodeMessageCursor({ createdAt, id: UUID });
    expect(decodeMessageCursor(cursor)).toEqual({
      createdAt: '2026-12-14T07:00:00.123Z',
      id: UUID,
    });
  });

  it('round-trips an ISO microsecond string', () => {
    const cursor = encodeMessageCursor({
      createdAt: '2026-12-14T07:00:00.123456Z',
      id: UUID,
    });
    expect(decodeMessageCursor(cursor)).toEqual({
      createdAt: '2026-12-14T07:00:00.123456Z',
      id: UUID,
    });
  });

  it('rejects empty string', () => {
    expectInvalidCursor(() => decodeMessageCursor(''));
  });

  it('rejects overlong string', () => {
    expectInvalidCursor(() => decodeMessageCursor('a'.repeat(257)));
  });

  it('rejects malformed base64url', () => {
    expectInvalidCursor(() => decodeMessageCursor('!!!not-valid-base64url!!!'));
  });

  it('rejects JSON that is not a 2-element array', () => {
    const bad = Buffer.from(JSON.stringify({ createdAt: 'x', id: UUID })).toString(
      'base64url',
    );
    expectInvalidCursor(() => decodeMessageCursor(bad));
  });

  it('rejects invalid date', () => {
    const bad = Buffer.from(JSON.stringify(['not-a-date', UUID])).toString(
      'base64url',
    );
    expectInvalidCursor(() => decodeMessageCursor(bad));
  });

  it('rejects invalid UUID', () => {
    const bad = Buffer.from(JSON.stringify(['2026-12-14T07:00:00.000000Z', 'not-a-uuid'])).toString(
      'base64url',
    );
    expectInvalidCursor(() => decodeMessageCursor(bad));
  });
});
