import type { ChannelRole, ChannelType } from '../../generated/prisma/client.js';

export interface ChannelUser {
  id: string;
  displayName: string;
}

export interface ChannelMemberDto extends ChannelUser {
  role: ChannelRole;
  joinedAt: string;
}

export interface ChannelMessagePreview {
  id: string;
  content: string;
  createdAt: string;
  sender: ChannelUser;
}

export interface ChannelSummary {
  id: string;
  type: ChannelType;
  name: string | null;
  memberCount: number;
  lastReadAt: string | null;
  lastReadMessageId: string | null;
  lastMessage: ChannelMessagePreview | null;
  otherUser: ChannelUser | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChannelDetail {
  id: string;
  type: ChannelType;
  name: string | null;
  description: string | null;
  createdById: string;
  myRole: ChannelRole;
  memberCount: number;
  members: ChannelMemberDto[];
  otherUser: ChannelUser | null;
  createdAt: string;
  updatedAt: string;
}
