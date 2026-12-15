import { Module } from '@nestjs/common';
import { ChannelsModule } from '../channels/channels.module.js';
import { RealtimeModule } from '../realtime/realtime.module.js';
import {
  ChannelMessagesController,
  MessagesController,
} from './messages.controller.js';
import { MessagesService } from './messages.service.js';

@Module({
  imports: [ChannelsModule, RealtimeModule],
  controllers: [ChannelMessagesController, MessagesController],
  providers: [MessagesService],
  exports: [MessagesService],
})
export class MessagesModule {}
