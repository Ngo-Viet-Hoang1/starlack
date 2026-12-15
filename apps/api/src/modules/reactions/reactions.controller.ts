import {
  Body,
  Controller,
  Delete,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import type { AuthUser } from '../access-token/access-token.service.js';
import {
  addReactionSchema,
  emojiSchema,
  type AddReactionInput,
} from './reactions.schemas.js';
import { ReactionsService } from './reactions.service.js';
import type { ReactionDto } from './reactions.types.js';

const messageIdParam = { schema: z.uuid() };
const emojiParam = { schema: emojiSchema };

@ApiTags('reactions')
@ApiBearerAuth()
@Controller('messages/:messageId/reactions')
@UseGuards(JwtAuthGuard)
export class ReactionsController {
  constructor(private readonly reactions: ReactionsService) {}

  @Post()
  @ApiOperation({ summary: 'Add an emoji reaction to a message (idempotent)' })
  async add(
    @CurrentUser() user: AuthUser,
    @Param('messageId', messageIdParam) messageId: string,
    @Body({ schema: addReactionSchema }) input: AddReactionInput,
    @Res({ passthrough: true }) res: Response,
  ): Promise<ReactionDto> {
    const result = await this.reactions.add(user.id, messageId, input.emoji);
    res.status(result.created ? HttpStatus.CREATED : HttpStatus.OK);
    return result.reaction;
  }

  @Delete(':emoji')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Remove an emoji reaction from a message (idempotent)',
  })
  async remove(
    @CurrentUser() user: AuthUser,
    @Param('messageId', messageIdParam) messageId: string,
    @Param('emoji', emojiParam) emoji: string,
  ): Promise<void> {
    await this.reactions.remove(user.id, messageId, emoji);
  }
}
