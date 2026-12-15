import { Logger } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  SubscribeMessage,
  type OnGatewayConnection,
  type OnGatewayInit,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { PrismaService } from '../../prisma/prisma.service.js';
import { RedisService } from '../../redis/redis.service.js';
import {
  AccessTokenService,
  InvalidAccessTokenError,
  type AuthUser,
} from '../access-token/access-token.service.js';
import type { ChannelMembershipEvents } from '../channels/channel-membership.events.js';
import type { MessageEventsPublisher } from '../messages/message-events.publisher.js';
import type { MessageDto } from '../messages/messages.types.js';
import type { ReactionEventsPublisher } from '../reactions/reaction-events.publisher.js';
import type { ReactionUpdateEvent } from '../reactions/reactions.types.js';
import {
  RealtimeSyncService,
  type SyncChannelResult,
} from './realtime-sync.service.js';
import { REALTIME_EVENTS, channelRoom, userRoom } from './realtime.events.js';
import { syncPayloadSchema, typingPayloadSchema } from './realtime.schemas.js';

const BEARER = /^Bearer\s+(\S+)$/i;

type SyncAck =
  | { ok: true; channels: SyncChannelResult[] }
  | {
      ok: false;
      errorCode: 'UNAUTHORIZED' | 'VALIDATION_FAILED' | 'INTERNAL_ERROR';
    };

// Socket.IO forwards `data` to the client's connect_error so it can branch on errorCode.
class WsAuthError extends Error {
  readonly data: { errorCode: string };

  constructor(errorCode: string) {
    super('Unauthorized');
    this.data = { errorCode };
  }
}

function extractToken(socket: Socket): string | undefined {
  const fromAuth: unknown = socket.handshake.auth?.token;
  if (typeof fromAuth === 'string' && fromAuth.length > 0) {
    return fromAuth;
  }
  return BEARER.exec(socket.handshake.headers.authorization ?? '')?.[1];
}

@WebSocketGateway()
export class ChatGateway
  implements
    OnGatewayInit,
    OnGatewayConnection,
    MessageEventsPublisher,
    ChannelMembershipEvents,
    ReactionEventsPublisher
{
  private readonly logger = new Logger(ChatGateway.name);

  @WebSocketServer()
  server: Server;

  constructor(
    private readonly accessTokens: AccessTokenService,
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly syncService: RealtimeSyncService,
  ) {}

  // Authenticate during the handshake so unauthenticated sockets never reach handleConnection.
  afterInit(server: Server): void {
    server.use((socket, next) => {
      void this.authenticate(socket).then(
        () => next(),
        (error: unknown) =>
          next(
            error instanceof Error ? error : new WsAuthError('INVALID_TOKEN'),
          ),
      );
    });
  }

  async handleConnection(client: Socket): Promise<void> {
    const user = client.data.user as AuthUser | undefined;
    if (!user) {
      client.disconnect(true);
      return;
    }

    try {
      const memberships = await this.prisma.channelMember.findMany({
        where: { userId: user.id, channel: { deletedAt: null } },
        select: { channelId: true },
      });
      const channelIds = memberships.map((m) => m.channelId);

      await client.join([userRoom(user.id), ...channelIds.map(channelRoom)]);
      // Clients must wait for this before relying on room delivery.
      client.emit(REALTIME_EVENTS.SESSION_READY, { channelIds });
    } catch (error) {
      this.logger.error(
        'Failed to initialise socket session',
        error instanceof Error ? error.stack : String(error),
      );
      client.disconnect(true);
    }
  }

  publishMessageCreated(message: MessageDto): void {
    this.server
      .to(channelRoom(message.channelId))
      .emit(REALTIME_EVENTS.MESSAGE_NEW, message);
  }

  publishReactionUpdated(event: ReactionUpdateEvent): void {
    this.server
      .to(channelRoom(event.channelId))
      .emit(REALTIME_EVENTS.REACTION_UPDATE, event);
  }

  membersAdded(channelId: string, userIds: string[]): void {
    if (userIds.length === 0) return;
    this.server.in(userIds.map(userRoom)).socketsJoin(channelRoom(channelId));
  }

  memberRemoved(channelId: string, userId: string): void {
    this.server.in(userRoom(userId)).socketsLeave(channelRoom(channelId));
  }

  channelDeleted(channelId: string): void {
    const room = channelRoom(channelId);
    this.server.in(room).socketsLeave(room);
  }

  @SubscribeMessage(REALTIME_EVENTS.TYPING)
  async handleTyping(
    @ConnectedSocket() client: Socket,
    @MessageBody() raw: unknown,
  ): Promise<void> {
    const user = client.data.user as AuthUser | undefined;
    if (!user) return;

    const parsed = typingPayloadSchema.safeParse(raw);
    if (!parsed.success) return;

    const room = channelRoom(parsed.data.channelId);
    if (!client.rooms.has(room)) return;

    try {
      const acquired = await this.redis.acquireTypingLock(
        parsed.data.channelId,
        user.id,
      );
      if (!acquired) return;
    } catch (error) {
      this.logger.warn(
        `Typing throttle unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }

    client.to(room).emit(REALTIME_EVENTS.TYPING, {
      channelId: parsed.data.channelId,
      userId: user.id,
    });
  }

  @SubscribeMessage(REALTIME_EVENTS.SYNC)
  async handleSync(
    @ConnectedSocket() client: Socket,
    @MessageBody() raw: unknown,
  ): Promise<SyncAck> {
    const user = client.data.user as AuthUser | undefined;
    if (!user) return { ok: false, errorCode: 'UNAUTHORIZED' };

    const parsed = syncPayloadSchema.safeParse(raw);
    if (!parsed.success) return { ok: false, errorCode: 'VALIDATION_FAILED' };

    try {
      const channels = await this.syncService.syncForUser(user.id, parsed.data);
      return { ok: true, channels };
    } catch (error) {
      this.logger.error(
        'Failed to sync missed messages',
        error instanceof Error ? error.stack : String(error),
      );
      return { ok: false, errorCode: 'INTERNAL_ERROR' };
    }
  }

  private async authenticate(socket: Socket): Promise<void> {
    const token = extractToken(socket);
    if (!token) {
      throw new WsAuthError('MISSING_TOKEN');
    }

    try {
      socket.data.user = await this.accessTokens.verify(token);
    } catch (error) {
      if (error instanceof InvalidAccessTokenError) {
        throw new WsAuthError(
          error.reason === 'expired' ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN',
        );
      }
      throw error;
    }
  }
}
