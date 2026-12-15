export const CHANNEL_MEMBERSHIP_EVENTS = Symbol('CHANNEL_MEMBERSHIP_EVENTS');

export interface ChannelMembershipEvents {
  membersAdded(channelId: string, userIds: string[]): void;
  memberRemoved(channelId: string, userId: string): void;
  channelDeleted(channelId: string): void;
}
