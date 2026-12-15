import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type {
  AttachmentDto,
  PresignAttachmentResponse,
} from '../src/modules/attachments/attachments.types.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createTestApp } from './app.js';
import {
  bearer,
  createChannel,
  expectProblem,
  registerUser,
  type TestUser,
} from './chat-helpers.js';
import { truncateAll } from './db.js';
import { StorageService } from '../src/modules/storage/storage.service.js';

const NONEXISTENT_UUID = '00000000-0000-4000-8000-000000000000';

describe('attachments (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let storage: StorageService;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    storage = app.get(StorageService);
  });

  beforeEach(async () => {
    await truncateAll(prisma);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  function presignReq(
    user: TestUser,
    body: Record<string, unknown>,
  ): Promise<request.Response> {
    return http().post('/attachments/presign').set(bearer(user)).send(body);
  }

  function confirmReq(
    user: TestUser,
    attachmentId: string,
    body?: Record<string, unknown>,
  ): Promise<request.Response> {
    const req = http()
      .post(`/attachments/${attachmentId}/confirm`)
      .set(bearer(user));
    return body ? req.send(body) : req;
  }

  async function sendMessage(
    user: TestUser,
    channelId: string,
    content = 'with attachment',
  ): Promise<string> {
    const res = await http()
      .post(`/channels/${channelId}/messages`)
      .set(bearer(user))
      .send({ content });
    expect(res.status).toBe(201);
    return (res.body as { id: string }).id;
  }

  it('enforces auth and BOLA on presign and confirm', async () => {
    const alice = await registerUser(app);
    const bob = await registerUser(app);
    const channel = await createChannel(app, alice, { type: 'PRIVATE' });

    expectProblem(
      await http()
        .post('/attachments/presign')
        .send({ channelId: channel.id, mime: 'text/plain', size: 10 }),
      401,
      'MISSING_TOKEN',
    );
    expectProblem(
      await http().post(`/attachments/${NONEXISTENT_UUID}/confirm`),
      401,
      'MISSING_TOKEN',
    );

    expectProblem(
      await presignReq(bob, {
        channelId: channel.id,
        mime: 'text/plain',
        size: 10,
      }),
      403,
      'NOT_A_CHANNEL_MEMBER',
    );

    const presignRes = await presignReq(alice, {
      channelId: channel.id,
      mime: 'text/plain',
      size: 10,
    });
    expect(presignRes.status).toBe(201);
    const { attachmentId } = presignRes.body as PresignAttachmentResponse;

    expectProblem(
      await confirmReq(bob, attachmentId),
      403,
      'ATTACHMENT_ACCESS_DENIED',
    );
    expectProblem(
      await confirmReq(alice, NONEXISTENT_UUID),
      403,
      'ATTACHMENT_ACCESS_DENIED',
    );
  });

  it('rejects disallowed mime, invalid size, and unknown fields with 400 VALIDATION_FAILED', async () => {
    const alice = await registerUser(app);
    const channel = await createChannel(app, alice);

    const invalidBodies: Array<Record<string, unknown>> = [
      { channelId: channel.id, mime: 'text/html', size: 10 },
      { channelId: channel.id, mime: 'text/plain', size: 0 },
      { channelId: channel.id, mime: 'text/plain', size: 10 * 1024 * 1024 + 1 },
      { channelId: channel.id, mime: 'text/plain', size: 10, extra: true },
    ];

    for (const body of invalidBodies) {
      expectProblem(await presignReq(alice, body), 400, 'VALIDATION_FAILED');
    }
  });

  it('presigns, uploads directly to Silo/MinIO, confirms, and links messageId idempotently', async () => {
    const alice = await registerUser(app);
    const channel = await createChannel(app, alice);
    const messageId = await sendMessage(alice, channel.id);

    const content = 'hello silo attachment';
    const size = Buffer.byteLength(content, 'utf8');

    const presignRes = await presignReq(alice, {
      channelId: channel.id,
      mime: 'text/plain',
      size,
    });
    expect(presignRes.status).toBe(201);
    const presigned = presignRes.body as PresignAttachmentResponse;
    expect(presigned.objectKey).toBe(
      `channels/${channel.id}/${presigned.attachmentId}`,
    );
    expect(presigned.expiresIn).toBe(300);

    const putRes = await fetch(presigned.uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': 'text/plain',
        'Content-Length': String(size),
      },
      body: content,
    });
    expect(putRes.ok).toBe(true);

    const confirmRes = await confirmReq(alice, presigned.attachmentId, {
      messageId,
    });
    expect(confirmRes.status).toBe(200);
    const dto = confirmRes.body as AttachmentDto;
    expect(dto).toMatchObject({
      id: presigned.attachmentId,
      channelId: channel.id,
      messageId,
      uploaderId: alice.id,
      objectKey: presigned.objectKey,
      mime: 'text/plain',
      size,
      status: 'CONFIRMED',
    });

    const repeatRes = await confirmReq(alice, presigned.attachmentId, {
      messageId,
    });
    expect(repeatRes.status).toBe(200);
    expect(repeatRes.body).toEqual(dto);
  });

  it('rejects confirm with 400 ATTACHMENT_NOT_UPLOADED when object was never uploaded', async () => {
    const alice = await registerUser(app);
    const channel = await createChannel(app, alice);

    const presignRes = await presignReq(alice, {
      channelId: channel.id,
      mime: 'text/plain',
      size: 16,
    });
    expect(presignRes.status).toBe(201);
    const { attachmentId } = presignRes.body as PresignAttachmentResponse;

    expectProblem(
      await confirmReq(alice, attachmentId),
      400,
      'ATTACHMENT_NOT_UPLOADED',
    );
  });

  it('rejects confirm when stored object size or mime mismatches presigned metadata', async () => {
    const alice = await registerUser(app);
    const channel = await createChannel(app, alice);

    const presignRes = await presignReq(alice, {
      channelId: channel.id,
      mime: 'image/png',
      size: 100,
    });
    expect(presignRes.status).toBe(201);
    const { attachmentId } = presignRes.body as PresignAttachmentResponse;

    vi.spyOn(storage, 'headObject').mockResolvedValueOnce({
      contentLength: 200,
      contentType: 'image/png',
    });
    expectProblem(
      await confirmReq(alice, attachmentId),
      400,
      'ATTACHMENT_SIZE_MISMATCH',
    );

    vi.spyOn(storage, 'headObject').mockResolvedValueOnce({
      contentLength: 100,
      contentType: 'text/html',
    });
    expectProblem(
      await confirmReq(alice, attachmentId),
      400,
      'ATTACHMENT_MIME_MISMATCH',
    );
  });

  it('rejects invalid messageId ownership/channel and conflicting relink with 400/409', async () => {
    const alice = await registerUser(app);
    const bob = await registerUser(app);
    const channelA = await createChannel(app, alice, { memberIds: [bob.id] });
    const channelB = await createChannel(app, alice);

    const aliceMsgA1 = await sendMessage(alice, channelA.id, 'a1');
    const aliceMsgA2 = await sendMessage(alice, channelA.id, 'a2');
    const bobMsgA = await sendMessage(bob, channelA.id, 'bob msg');
    const aliceMsgB = await sendMessage(alice, channelB.id, 'other channel');

    const body = 'abc';
    const size = Buffer.byteLength(body, 'utf8');
    const presignRes = await presignReq(alice, {
      channelId: channelA.id,
      mime: 'text/plain',
      size,
    });
    expect(presignRes.status).toBe(201);
    const { attachmentId, uploadUrl } =
      presignRes.body as PresignAttachmentResponse;

    const putRes = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': 'text/plain',
        'Content-Length': String(size),
      },
      body,
    });
    expect(putRes.ok).toBe(true);

    expectProblem(
      await confirmReq(alice, attachmentId, { messageId: bobMsgA }),
      400,
      'INVALID_ATTACHMENT_MESSAGE',
    );
    expectProblem(
      await confirmReq(alice, attachmentId, { messageId: aliceMsgB }),
      400,
      'INVALID_ATTACHMENT_MESSAGE',
    );

    const confirmed = await confirmReq(alice, attachmentId, {
      messageId: aliceMsgA1,
    });
    expect(confirmed.status).toBe(200);

    expectProblem(
      await confirmReq(alice, attachmentId, { messageId: aliceMsgA2 }),
      409,
      'ATTACHMENT_ALREADY_LINKED',
    );
  });
});
