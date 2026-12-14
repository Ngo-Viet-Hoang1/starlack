import { Module } from '@nestjs/common';
import { ChannelsModule } from '../channels/channels.module.js';
import {
  MESSAGE_EVENTS_PUBLISHER,
  NoopMessageEventsPublisher,
} from './message-events.publisher.js';
import {
  ChannelMessagesController,
  MessagesController,
} from './messages.controller.js';
import { MessagesService } from './messages.service.js';

@Module({
  imports: [ChannelsModule],
  controllers: [ChannelMessagesController, MessagesController],
  providers: [
    MessagesService,
    NoopMessageEventsPublisher,
    {
      provide: MESSAGE_EVENTS_PUBLISHER,
      useExisting: NoopMessageEventsPublisher,
    },
  ],
  exports: [MessagesService, MESSAGE_EVENTS_PUBLISHER],
})
export class MessagesModule {}
