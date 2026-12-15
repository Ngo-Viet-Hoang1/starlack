import { Logger } from '@nestjs/common';
import {
  type OnGatewayConnection,
  type OnGatewayInit,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import {
  AccessTokenService,
  InvalidAccessTokenError,
  type AuthUser,
} from '../access-token/access-token.service.js';
import type { ChannelMembershipEvents } from '../channels/channel-membership.events.js';
import type { MessageEventsPublisher } from '../messages/message-events.publisher.js';
import type { MessageDto } from '../messages/messages.types.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { REALTIME_EVENTS, channelRoom, userRoom } from './realtime.events.js';

const BEARER = /^Bearer\s+(\S+)$/i;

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
    ChannelMembershipEvents
{
  private readonly logger = new Logger(ChatGateway.name);

  @WebSocketServer()
  server: Server;

  constructor(
    private readonly accessTokens: AccessTokenService,
    private readonly prisma: PrismaService,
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
