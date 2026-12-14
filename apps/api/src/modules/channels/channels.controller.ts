import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { CurrentUser } from '../../common/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard.js';
import { ChannelRole } from '../../generated/prisma/client.js';
import type { AuthUser } from '../access-token/access-token.service.js';
import type { ChannelMembership } from './channel-access.service.js';
import { ChannelMemberGuard } from './channel-member.guard.js';
import {
  ChannelRoles,
  CurrentChannelMembership,
} from './channels.decorators.js';
import {
  addMembersSchema,
  createChannelSchema,
  directChannelSchema,
  markReadSchema,
  transferOwnershipSchema,
  updateChannelSchema,
  updateMemberRoleSchema,
  type AddMembersInput,
  type CreateChannelInput,
  type DirectChannelInput,
  type MarkReadInput,
  type TransferOwnershipInput,
  type UpdateChannelInput,
  type UpdateMemberRoleInput,
} from './channels.schemas.js';
import { ChannelMembersService } from './channel-members.service.js';
import { ChannelsService } from './channels.service.js';
import type {
  ChannelDetail,
  ChannelMemberDto,
  ChannelSummary,
} from './channels.types.js';

const channelIdParam = { schema: z.uuid() };
const userIdParam = { schema: z.uuid() };

@ApiTags('channels')
@ApiBearerAuth()
@Controller('channels')
@UseGuards(JwtAuthGuard)
export class ChannelsController {
  constructor(
    private readonly channels: ChannelsService,
    private readonly members: ChannelMembersService,
  ) {}

  @Post()
  @ApiOperation({ summary: 'Create a public or private channel' })
  create(
    @CurrentUser() user: AuthUser,
    @Body({ schema: createChannelSchema }) input: CreateChannelInput,
  ): Promise<ChannelDetail> {
    return this.channels.createChannel(user.id, input);
  }

  @Get()
  @ApiOperation({ summary: 'List channels the current user belongs to' })
  list(@CurrentUser() user: AuthUser): Promise<ChannelSummary[]> {
    return this.channels.listForUser(user.id);
  }

  @Post('dm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get or create a 1-1 direct channel' })
  direct(
    @CurrentUser() user: AuthUser,
    @Body({ schema: directChannelSchema }) input: DirectChannelInput,
  ): Promise<ChannelDetail> {
    return this.channels.getOrCreateDirect(user.id, input.userId);
  }

  @Post(':channelId/join')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Self-join a public channel' })
  join(
    @CurrentUser() user: AuthUser,
    @Param('channelId', channelIdParam) channelId: string,
  ): Promise<ChannelDetail> {
    return this.channels.joinPublic(user.id, channelId);
  }

  @Get(':channelId')
  @UseGuards(ChannelMemberGuard)
  @ApiOperation({ summary: 'Get channel details' })
  detail(
    @CurrentUser() user: AuthUser,
    @Param('channelId', channelIdParam) channelId: string,
  ): Promise<ChannelDetail> {
    return this.channels.getDetail(user.id, channelId);
  }

  @Patch(':channelId')
  @UseGuards(ChannelMemberGuard)
  @ChannelRoles(ChannelRole.OWNER, ChannelRole.ADMIN)
  @ApiOperation({ summary: 'Update channel name or description' })
  update(
    @CurrentUser() user: AuthUser,
    @CurrentChannelMembership() membership: ChannelMembership,
    @Body({ schema: updateChannelSchema }) input: UpdateChannelInput,
  ): Promise<ChannelDetail> {
    return this.channels.update(user.id, membership, input);
  }

  @Delete(':channelId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(ChannelMemberGuard)
  @ChannelRoles(ChannelRole.OWNER)
  @ApiOperation({ summary: 'Soft-delete a channel (owner only)' })
  async remove(
    @CurrentChannelMembership() membership: ChannelMembership,
  ): Promise<void> {
    await this.channels.softDelete(membership);
  }

  @Get(':channelId/members')
  @UseGuards(ChannelMemberGuard)
  @ApiOperation({ summary: 'List members of a channel' })
  listMembers(
    @CurrentUser() user: AuthUser,
    @Param('channelId', channelIdParam) channelId: string,
  ): Promise<ChannelMemberDto[]> {
    return this.members.listMembers(user.id, channelId);
  }

  @Post(':channelId/members')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ChannelMemberGuard)
  @ChannelRoles(ChannelRole.OWNER, ChannelRole.ADMIN)
  @ApiOperation({ summary: 'Add members to a channel' })
  addMembers(
    @CurrentUser() user: AuthUser,
    @CurrentChannelMembership() membership: ChannelMembership,
    @Body({ schema: addMembersSchema }) input: AddMembersInput,
  ): Promise<ChannelDetail> {
    return this.members.addMembers(user.id, membership, input);
  }

  // Static 'me' route must precede ':userId' so it is matched first.
  @Delete(':channelId/members/me')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(ChannelMemberGuard)
  @ApiOperation({ summary: 'Leave a channel' })
  async leave(
    @CurrentUser() user: AuthUser,
    @CurrentChannelMembership() membership: ChannelMembership,
  ): Promise<void> {
    await this.members.leave(user.id, membership);
  }

  @Delete(':channelId/members/:userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(ChannelMemberGuard)
  @ChannelRoles(ChannelRole.OWNER, ChannelRole.ADMIN)
  @ApiOperation({ summary: 'Remove a member from a channel' })
  async removeMember(
    @CurrentUser() user: AuthUser,
    @CurrentChannelMembership() membership: ChannelMembership,
    @Param('userId', userIdParam) userId: string,
  ): Promise<void> {
    await this.members.removeMember(user.id, membership, userId);
  }

  @Patch(':channelId/members/:userId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(ChannelMemberGuard)
  @ChannelRoles(ChannelRole.OWNER)
  @ApiOperation({ summary: 'Update a member role (owner only)' })
  async updateMemberRole(
    @CurrentChannelMembership() membership: ChannelMembership,
    @Param('userId', userIdParam) userId: string,
    @Body({ schema: updateMemberRoleSchema }) input: UpdateMemberRoleInput,
  ): Promise<void> {
    await this.members.updateMemberRole(membership, userId, input.role);
  }

  @Post(':channelId/transfer')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(ChannelMemberGuard)
  @ChannelRoles(ChannelRole.OWNER)
  @ApiOperation({ summary: 'Transfer channel ownership (owner only)' })
  async transfer(
    @CurrentUser() user: AuthUser,
    @CurrentChannelMembership() membership: ChannelMembership,
    @Body({ schema: transferOwnershipSchema }) input: TransferOwnershipInput,
  ): Promise<void> {
    await this.members.transferOwnership(user.id, membership, input.userId);
  }

  @Post(':channelId/read')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(ChannelMemberGuard)
  @ApiOperation({ summary: 'Mark channel as read' })
  async markRead(
    @CurrentUser() user: AuthUser,
    @Param('channelId', channelIdParam) channelId: string,
    @Body({ schema: markReadSchema }) input: MarkReadInput,
  ): Promise<void> {
    await this.members.markRead(user.id, channelId, input);
  }
}
