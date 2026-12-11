import { ServiceUnavailableException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { HealthController } from './health.controller.js';

describe('HealthController', () => {
  const controllerWith = (queryRaw: ReturnType<typeof vi.fn>) =>
    new HealthController({ $queryRaw: queryRaw } as unknown as PrismaService);

  it('reports ok when the database answers', async () => {
    const controller = controllerWith(
      vi.fn().mockResolvedValue([{ '?column?': 1 }]),
    );

    expect(await controller.check()).toEqual({ status: 'ok', database: 'up' });
  });

  it('turns a database failure into 503 DATABASE_DOWN without leaking the cause', async () => {
    const controller = controllerWith(
      vi
        .fn()
        .mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.5:5432')),
    );

    const error = await controller.check().then(
      () => undefined,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect((error as ServiceUnavailableException).errorCode).toBe(
      'DATABASE_DOWN',
    );
    expect(
      JSON.stringify((error as ServiceUnavailableException).getResponse()),
    ).not.toContain('10.0.0.5');
  });
});
