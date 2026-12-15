import { Module } from '@nestjs/common';
import { CHANNEL_MEMBERSHIP_EVENTS } from '../channels/channel-membership.events.js';
import { MESSAGE_EVENTS_PUBLISHER } from '../messages/message-events.publisher.js';
import { REACTION_EVENTS_PUBLISHER } from '../reactions/reaction-events.publisher.js';
import { ChatGateway } from './chat.gateway.js';
import { RealtimeSyncService } from './realtime-sync.service.js';

@Module({
  providers: [
    RealtimeSyncService,
    ChatGateway,
    { provide: MESSAGE_EVENTS_PUBLISHER, useExisting: ChatGateway },
    { provide: CHANNEL_MEMBERSHIP_EVENTS, useExisting: ChatGateway },
    { provide: REACTION_EVENTS_PUBLISHER, useExisting: ChatGateway },
  ],
  exports: [
    MESSAGE_EVENTS_PUBLISHER,
    CHANNEL_MEMBERSHIP_EVENTS,
    REACTION_EVENTS_PUBLISHER,
  ],
})
export class RealtimeModule {}
