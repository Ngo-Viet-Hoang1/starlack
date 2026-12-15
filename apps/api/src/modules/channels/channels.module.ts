import { Module } from '@nestjs/common';
import { RealtimeModule } from '../realtime/realtime.module.js';
import { ChannelAccessService } from './channel-access.service.js';
import { ChannelMemberGuard } from './channel-member.guard.js';
import { ChannelMembersService } from './channel-members.service.js';
import { ChannelsController } from './channels.controller.js';
import { ChannelsService } from './channels.service.js';

@Module({
  controllers: [ChannelsController],
  providers: [
    ChannelsService,
    ChannelMembersService,
    ChannelAccessService,
    ChannelMemberGuard,
  ],
  imports: [RealtimeModule],
  exports: [
    ChannelsService,
    ChannelMembersService,
    ChannelAccessService,
    ChannelMemberGuard,
  ],
})
export class ChannelsModule {}
