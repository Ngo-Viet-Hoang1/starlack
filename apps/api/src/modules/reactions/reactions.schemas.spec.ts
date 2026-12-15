import { describe, expect, it } from 'vitest';
import { addReactionSchema, emojiSchema } from './reactions.schemas.js';

describe('reactions schemas', () => {
  it('trims whitespace around emoji', () => {
    expect(emojiSchema.parse('  👍  ')).toBe('👍');
    expect(addReactionSchema.parse({ emoji: '  👍  ' })).toEqual({
      emoji: '👍',
    });
  });

  it.each([
    ['empty string', ''],
    ['blank whitespace', '   '],
    ['longer than 32 chars', 'x'.repeat(33)],
  ])('rejects %s', (_label, emoji) => {
    expect(emojiSchema.safeParse(emoji).success).toBe(false);
    expect(addReactionSchema.safeParse({ emoji }).success).toBe(false);
  });

  it('rejects unknown keys in addReactionSchema', () => {
    expect(addReactionSchema.safeParse({ emoji: '👍', extra: 1 }).success).toBe(
      false,
    );
  });

  it.each([
    ['1 char', 'a'],
    ['32 chars', 'x'.repeat(32)],
  ])('accepts boundary length (%s)', (_label, emoji) => {
    expect(emojiSchema.safeParse(emoji).success).toBe(true);
    expect(addReactionSchema.safeParse({ emoji }).success).toBe(true);
  });
});
