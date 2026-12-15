import type { ChannelType } from '../../generated/prisma/client.js';

export interface SearchHitSenderDto {
  id: string;
  displayName: string;
}

export interface SearchHitDto {
  id: string;
  channelId: string;
  channelName: string | null;
  channelType: ChannelType;
  sender: SearchHitSenderDto;
  content: string;
  createdAt: string;
}

export interface SearchMessagesPage {
  items: SearchHitDto[];
  hasMore: boolean;
  nextCursor: string | null;
}
