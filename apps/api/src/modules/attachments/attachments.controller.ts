import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import type { AuthUser } from '../access-token/access-token.service.js';
import {
  confirmAttachmentSchema,
  presignAttachmentSchema,
  type ConfirmAttachmentInput,
  type PresignAttachmentInput,
} from './attachments.schemas.js';
import { AttachmentsService } from './attachments.service.js';
import type {
  AttachmentDto,
  PresignAttachmentResponse,
} from './attachments.types.js';

const attachmentIdParam = { schema: z.uuid() };

@ApiTags('attachments')
@ApiBearerAuth()
@Controller('attachments')
@UseGuards(JwtAuthGuard)
export class AttachmentsController {
  constructor(private readonly attachments: AttachmentsService) {}

  @Post('presign')
  @ApiOperation({ summary: 'Generate a presigned S3 PUT URL for upload' })
  presign(
    @CurrentUser() user: AuthUser,
    @Body({ schema: presignAttachmentSchema }) input: PresignAttachmentInput,
  ): Promise<PresignAttachmentResponse> {
    return this.attachments.presign(user.id, input);
  }

  @Post(':attachmentId/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Verify uploaded object via S3 HeadObject and mark CONFIRMED',
  })
  confirm(
    @CurrentUser() user: AuthUser,
    @Param('attachmentId', attachmentIdParam) attachmentId: string,
    @Body({ schema: confirmAttachmentSchema }) input: ConfirmAttachmentInput,
  ): Promise<AttachmentDto> {
    return this.attachments.confirm(user.id, attachmentId, input);
  }
}
