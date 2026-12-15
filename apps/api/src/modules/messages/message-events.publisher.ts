import type { MessageDto } from './messages.types.js';

export const MESSAGE_EVENTS_PUBLISHER = Symbol('MESSAGE_EVENTS_PUBLISHER');

export interface MessageEventsPublisher {
  publishMessageCreated(message: MessageDto): void;
}
