import { describe, expect, it } from 'vitest';
import {
  listMessagesQuerySchema,
  messageContextQuerySchema,
  sendMessageSchema,
} from './messages.schemas.js';

describe('sendMessageSchema', () => {
  it('trims content', () => {
    const result = sendMessageSchema.safeParse({ content: '  hello  ' });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.content).toBe('hello');
  });

  it('rejects empty content', () => {
    expect(sendMessageSchema.safeParse({ content: '' }).success).toBe(false);
  });

  it('rejects whitespace-only content', () => {
    expect(sendMessageSchema.safeParse({ content: '   ' }).success).toBe(false);
  });

  it('accepts 1 character content', () => {
    expect(sendMessageSchema.safeParse({ content: 'a' }).success).toBe(true);
  });

  it('accepts 4000 character content', () => {
    expect(sendMessageSchema.safeParse({ content: 'a'.repeat(4000) }).success).toBe(
      true,
    );
  });

  it('rejects 4001 character content', () => {
    expect(
      sendMessageSchema.safeParse({ content: 'a'.repeat(4001) }).success,
    ).toBe(false);
  });

  it('rejects unknown fields (strict object)', () => {
    const result = sendMessageSchema.safeParse({
      content: 'hello',
      unknownField: 1,
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((i) => i.code === 'unrecognized_keys')).toBe(
        true,
      );
    }
  });

  it('accepts clientMessageId within 1..64 chars', () => {
    expect(
      sendMessageSchema.safeParse({
        content: 'hello',
        clientMessageId: 'cm-1',
      }).success,
    ).toBe(true);
    expect(
      sendMessageSchema.safeParse({
        content: 'hello',
        clientMessageId: 'a'.repeat(64),
      }).success,
    ).toBe(true);
  });

  it('rejects clientMessageId longer than 64 chars', () => {
    expect(
      sendMessageSchema.safeParse({
        content: 'hello',
        clientMessageId: 'a'.repeat(65),
      }).success,
    ).toBe(false);
  });

  it('accepts valid parentMessageId UUID', () => {
    expect(
      sendMessageSchema.safeParse({
        content: 'hello',
        parentMessageId: '550e8400-e29b-41d4-a716-446655440000',
      }).success,
    ).toBe(true);
  });

  it('rejects invalid parentMessageId', () => {
    expect(
      sendMessageSchema.safeParse({
        content: 'hello',
        parentMessageId: 'not-a-uuid',
      }).success,
    ).toBe(false);
  });
});

describe('listMessagesQuerySchema', () => {
  it('defaults limit to 50', () => {
    const result = listMessagesQuerySchema.safeParse({});
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.limit).toBe(50);
  });

  it('coerces string limit to number', () => {
    const result = listMessagesQuerySchema.safeParse({ limit: '25' });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.limit).toBe(25);
      expect(typeof result.data.limit).toBe('number');
    }
  });

  it('rejects limit 0', () => {
    expect(listMessagesQuerySchema.safeParse({ limit: 0 }).success).toBe(false);
  });

  it('rejects limit 101', () => {
    expect(
      listMessagesQuerySchema.safeParse({ limit: 101 }).success,
    ).toBe(false);
  });

  it('rejects non-integer limit', () => {
    expect(listMessagesQuerySchema.safeParse({ limit: 1.5 }).success).toBe(
      false,
    );
  });

  it('accepts before only', () => {
    expect(
      listMessagesQuerySchema.safeParse({
        before: 'cursor',
      }).success,
    ).toBe(true);
  });

  it('accepts after only', () => {
    expect(
      listMessagesQuerySchema.safeParse({
        after: 'cursor',
      }).success,
    ).toBe(true);
  });

  it('rejects before and after together', () => {
    expect(
      listMessagesQuerySchema.safeParse({ before: 'a', after: 'b' }).success,
    ).toBe(false);
  });
});

describe('messageContextQuerySchema', () => {
  it('defaults limit to 20', () => {
    const result = messageContextQuerySchema.safeParse({});
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.limit).toBe(20);
  });

  it('coerces string limit to number', () => {
    const result = messageContextQuerySchema.safeParse({ limit: '10' });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.limit).toBe(10);
  });

  it('rejects limit 0', () => {
    expect(messageContextQuerySchema.safeParse({ limit: 0 }).success).toBe(
      false,
    );
  });

  it('rejects limit 51', () => {
    expect(messageContextQuerySchema.safeParse({ limit: 51 }).success).toBe(
      false,
    );
  });
});
