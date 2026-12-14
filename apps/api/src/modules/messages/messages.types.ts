export interface MessageSenderDto {
  id: string;
  displayName: string;
}

export interface MessageDto {
  id: string;
  channelId: string;
  sender: MessageSenderDto;
  content: string;
  clientMessageId: string | null;
  parentMessageId: string | null;
  createdAt: string;
  editedAt: string | null;
}

export interface MessagePage {
  items: MessageDto[];
  hasMore: boolean;
  nextCursor: string | null;
  newestCursor: string | null;
}

export interface MessageContext {
  targetId: string;
  items: MessageDto[];
  hasOlder: boolean;
  hasNewer: boolean;
  olderCursor: string | null;
  newerCursor: string | null;
}

export interface SendMessageResult {
  message: MessageDto;
  created: boolean;
}
