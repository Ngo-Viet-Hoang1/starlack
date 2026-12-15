export const REALTIME_EVENTS = {
  SESSION_READY: 'session:ready',
  MESSAGE_NEW: 'message:new',
} as const;

export function userRoom(userId: string): string {
  return `user:${userId}`;
}

export function channelRoom(channelId: string): string {
  return `channel:${channelId}`;
}
