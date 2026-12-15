import { describe, expect, it } from 'vitest';
import {
  ALLOWED_ATTACHMENT_MIMES,
  MAX_ATTACHMENT_BYTES,
  confirmAttachmentSchema,
  presignAttachmentSchema,
} from './attachments.schemas.js';

const VALID_UUID = '11111111-1111-4111-8111-111111111111';

describe('presignAttachmentSchema', () => {
  it('normalizes mime casing and whitespace', () => {
    expect(
      presignAttachmentSchema.parse({
        channelId: VALID_UUID,
        mime: '  IMAGE/PNG  ',
        size: 1024,
      }),
    ).toEqual({
      channelId: VALID_UUID,
      mime: 'image/png',
      size: 1024,
    });
  });

  it.each(ALLOWED_ATTACHMENT_MIMES)('accepts allowed mime %s', (mime) => {
    expect(
      presignAttachmentSchema.safeParse({
        channelId: VALID_UUID,
        mime,
        size: 128,
      }).success,
    ).toBe(true);
  });

  it.each([
    ['svg', 'image/svg+xml'],
    ['html', 'text/html'],
    ['exe', 'application/x-msdownload'],
    ['empty', ''],
  ])('rejects disallowed mime (%s)', (_label, mime) => {
    expect(
      presignAttachmentSchema.safeParse({
        channelId: VALID_UUID,
        mime,
        size: 128,
      }).success,
    ).toBe(false);
  });

  it.each([
    ['size 0', { channelId: VALID_UUID, mime: 'text/plain', size: 0 }],
    ['negative size', { channelId: VALID_UUID, mime: 'text/plain', size: -1 }],
    [
      'size above 10 MiB',
      {
        channelId: VALID_UUID,
        mime: 'text/plain',
        size: MAX_ATTACHMENT_BYTES + 1,
      },
    ],
    [
      'non-integer size',
      { channelId: VALID_UUID, mime: 'text/plain', size: 1.5 },
    ],
    ['invalid channelId', { channelId: 'bad', mime: 'text/plain', size: 10 }],
    [
      'unknown key',
      { channelId: VALID_UUID, mime: 'text/plain', size: 10, extra: 1 },
    ],
  ])('rejects %s', (_label, input) => {
    expect(presignAttachmentSchema.safeParse(input).success).toBe(false);
  });

  it('accepts size boundaries 1 and MAX_ATTACHMENT_BYTES', () => {
    expect(
      presignAttachmentSchema.safeParse({
        channelId: VALID_UUID,
        mime: 'text/plain',
        size: 1,
      }).success,
    ).toBe(true);
    expect(
      presignAttachmentSchema.safeParse({
        channelId: VALID_UUID,
        mime: 'text/plain',
        size: MAX_ATTACHMENT_BYTES,
      }).success,
    ).toBe(true);
  });
});

describe('confirmAttachmentSchema', () => {
  it('defaults undefined to empty object and accepts valid messageId', () => {
    expect(confirmAttachmentSchema.parse(undefined)).toEqual({});
    expect(confirmAttachmentSchema.parse({})).toEqual({});
    expect(confirmAttachmentSchema.parse({ messageId: VALID_UUID })).toEqual({
      messageId: VALID_UUID,
    });
  });

  it('rejects non-UUID messageId and unknown keys', () => {
    expect(
      confirmAttachmentSchema.safeParse({ messageId: 'bad' }).success,
    ).toBe(false);
    expect(
      confirmAttachmentSchema.safeParse({ messageId: VALID_UUID, extra: 1 })
        .success,
    ).toBe(false);
  });
});
