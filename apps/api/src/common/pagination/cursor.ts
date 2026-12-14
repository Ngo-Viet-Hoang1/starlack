import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

export interface MessageCursor {
  createdAt: string;
  id: string;
}

const MAX_CURSOR_LENGTH = 256;
const cursorTupleSchema = z.tuple([z.iso.datetime(), z.uuid()]);

export function encodeMessageCursor(input: {
  createdAt: Date | string;
  id: string;
}): string {
  const iso =
    input.createdAt instanceof Date
      ? input.createdAt.toISOString()
      : input.createdAt;
  return Buffer.from(JSON.stringify([iso, input.id]), 'utf8').toString(
    'base64url',
  );
}

export function decodeMessageCursor(raw: string): MessageCursor {
  if (raw.length === 0 || raw.length > MAX_CURSOR_LENGTH) {
    throw new BadRequestException('Invalid cursor', {
      errorCode: 'INVALID_CURSOR',
    });
  }

  try {
    const decoded = Buffer.from(raw, 'base64url').toString('utf8');
    if (Buffer.from(decoded, 'utf8').toString('base64url') !== raw) {
      throw new Error('Malformed base64url');
    }

    const parsed: unknown = JSON.parse(decoded);
    const [createdAt, id] = cursorTupleSchema.parse(parsed);

    if (Number.isNaN(Date.parse(createdAt))) {
      throw new Error('Invalid date');
    }

    return { createdAt, id };
  } catch {
    throw new BadRequestException('Invalid cursor', {
      errorCode: 'INVALID_CURSOR',
    });
  }
}
