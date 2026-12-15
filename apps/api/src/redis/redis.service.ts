import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';

@Injectable()
export class RedisService implements OnModuleDestroy {
  private readonly client: Redis;

  constructor(config: ConfigService) {
    this.client = new Redis(config.getOrThrow<string>('REDIS_URL'));
  }

  // Atomic 2s throttle lock per (channel, user); returns true only for the first caller in the window.
  async acquireTypingLock(
    channelId: string,
    userId: string,
    ttlSeconds = 2,
  ): Promise<boolean> {
    const result = await this.client.set(
      `typing:${channelId}:${userId}`,
      '1',
      'EX',
      ttlSeconds,
      'NX',
    );
    return result === 'OK';
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.quit().catch(() => {
      this.client.disconnect();
    });
  }
}
