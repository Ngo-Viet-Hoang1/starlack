import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Param,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import type { AuthUser } from '../access-token/access-token.service.js';
import { ChannelMemberGuard } from '../channels/channel-member.guard.js';
import {
  listMessagesQuerySchema,
  messageContextQuerySchema,
  sendMessageSchema,
  type ListMessagesQuery,
  type MessageContextQuery,
  type SendMessageInput,
} from './messages.schemas.js';
import { MessagesService } from './messages.service.js';
import type {
  MessageContext,
  MessageDto,
  MessagePage,
} from './messages.types.js';

const uuidParam = { schema: z.uuid() };

@ApiTags('messages')
@ApiBearerAuth()
@Controller('channels/:channelId/messages')
@UseGuards(JwtAuthGuard, ChannelMemberGuard)
export class ChannelMessagesController {
  constructor(private readonly messages: MessagesService) {}

  @Post()
  @ApiOperation({ summary: 'Send a message to a channel (idempotent with clientMessageId)' })
  async send(
    @CurrentUser() user: AuthUser,
    @Param('channelId', uuidParam) channelId: string,
    @Body({ schema: sendMessageSchema }) input: SendMessageInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<MessageDto> {
    const result = await this.messages.send(channelId, user.id, input);
    res.status(result.created ? HttpStatus.CREATED : HttpStatus.OK);
    return result.message;
  }

  @Get()
  @ApiOperation({ summary: 'List channel message history with bidirectional keyset pagination' })
  list(
    @Param('channelId', uuidParam) channelId: string,
    @Query({ schema: listMessagesQuerySchema }) query: ListMessagesQuery,
  ): Promise<MessagePage> {
    return this.messages.list(channelId, query);
  }
}

@ApiTags('messages')
@ApiBearerAuth()
@Controller('messages')
@UseGuards(JwtAuthGuard)
export class MessagesController {
  constructor(private readonly messages: MessagesService) {}

  @Get(':messageId/context')
  @ApiOperation({ summary: 'Get a message and surrounding messages for jump-to-context' })
  context(
    @CurrentUser() user: AuthUser,
    @Param('messageId', uuidParam) messageId: string,
    @Query({ schema: messageContextQuerySchema }) query: MessageContextQuery,
  ): Promise<MessageContext> {
    return this.messages.getContext(user.id, messageId, query.limit);
  }
}
