export const REALTIME_EVENTS = {
  SESSION_READY: 'session:ready',
  MESSAGE_NEW: 'message:new',
  TYPING: 'typing',
  REACTION_UPDATE: 'reaction:update',
  SYNC: 'sync',
} as const;

export function userRoom(userId: string): string {
  return `user:${userId}`;
}

export function channelRoom(channelId: string): string {
  return `channel:${channelId}`;
}
