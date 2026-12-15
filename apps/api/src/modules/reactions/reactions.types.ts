export type ReactionAction = 'added' | 'removed';

export interface ReactionDto {
  messageId: string;
  userId: string;
  emoji: string;
}

export interface AddReactionResult {
  reaction: ReactionDto;
  created: boolean;
}

export interface ReactionUpdateEvent {
  channelId: string;
  messageId: string;
  userId: string;
  emoji: string;
  action: ReactionAction;
}
