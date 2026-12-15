import { Module } from '@nestjs/common';
import { CHANNEL_MEMBERSHIP_EVENTS } from '../channels/channel-membership.events.js';
import { MESSAGE_EVENTS_PUBLISHER } from '../messages/message-events.publisher.js';
import { ChatGateway } from './chat.gateway.js';

@Module({
  providers: [
    ChatGateway,
    { provide: MESSAGE_EVENTS_PUBLISHER, useExisting: ChatGateway },
    { provide: CHANNEL_MEMBERSHIP_EVENTS, useExisting: ChatGateway },
  ],
  exports: [MESSAGE_EVENTS_PUBLISHER, CHANNEL_MEMBERSHIP_EVENTS],
})
export class RealtimeModule {}
