import { describe, expect, it } from 'vitest';
import { searchMessagesQuerySchema } from './search.schemas.js';
import { escapeLikePattern } from './search.service.js';

const VALID_UUID = '11111111-1111-4111-8111-111111111111';

describe('escapeLikePattern', () => {
  it('escapes %, _ and backslash', () => {
    expect(escapeLikePattern('100% foo_bar a\\b')).toBe(
      '100\\% foo\\_bar a\\\\b',
    );
  });

  it('keeps plain ASCII and Vietnamese text unchanged', () => {
    expect(escapeLikePattern('xin chào team')).toBe('xin chào team');
  });
});

describe('searchMessagesQuerySchema', () => {
  it('trims q and defaults limit to 20', () => {
    expect(searchMessagesQuerySchema.parse({ q: '  deploy  ' })).toEqual({
      q: 'deploy',
      limit: 20,
    });
  });

  it.each([
    ['missing q', {}],
    ['empty q', { q: '' }],
    ['q blank', { q: '   ' }],
    ['q single char after trim', { q: ' a ' }],
    ['q 101 chars', { q: 'x'.repeat(101) }],
  ])('rejects %s', (_label, input) => {
    expect(searchMessagesQuerySchema.safeParse(input).success).toBe(false);
  });

  it.each([
    ['q 2 chars', 'ab'],
    ['q 100 chars', 'x'.repeat(100)],
  ])('accepts %s', (_label, q) => {
    expect(searchMessagesQuerySchema.safeParse({ q }).success).toBe(true);
  });

  it('coerces string limit', () => {
    expect(
      searchMessagesQuerySchema.parse({ q: 'hello', limit: '15' }).limit,
    ).toBe(15);
  });

  it.each([
    ['0', 0],
    ['51', 51],
    ['1.5', 1.5],
    ['abc', 'abc'],
  ])('rejects invalid limit %s', (_label, limit) => {
    expect(
      searchMessagesQuerySchema.safeParse({ q: 'hello', limit }).success,
    ).toBe(false);
  });

  it('accepts limit bounds 1 and 50', () => {
    expect(
      searchMessagesQuerySchema.safeParse({ q: 'hello', limit: 1 }).success,
    ).toBe(true);
    expect(
      searchMessagesQuerySchema.safeParse({ q: 'hello', limit: 50 }).success,
    ).toBe(true);
  });

  it('accepts a valid channelId and rejects a non-UUID', () => {
    expect(
      searchMessagesQuerySchema.safeParse({ q: 'hello', channelId: VALID_UUID })
        .success,
    ).toBe(true);
    expect(
      searchMessagesQuerySchema.safeParse({
        q: 'hello',
        channelId: 'not-a-uuid',
      }).success,
    ).toBe(false);
  });

  it('accepts before strings between 1 and 256 chars', () => {
    expect(
      searchMessagesQuerySchema.safeParse({ q: 'hello', before: 'x' }).success,
    ).toBe(true);
    expect(
      searchMessagesQuerySchema.safeParse({
        q: 'hello',
        before: 'x'.repeat(256),
      }).success,
    ).toBe(true);
  });

  it('rejects empty before and before longer than 256 chars', () => {
    expect(
      searchMessagesQuerySchema.safeParse({ q: 'hello', before: '' }).success,
    ).toBe(false);
    expect(
      searchMessagesQuerySchema.safeParse({
        q: 'hello',
        before: 'x'.repeat(257),
      }).success,
    ).toBe(false);
  });
});
