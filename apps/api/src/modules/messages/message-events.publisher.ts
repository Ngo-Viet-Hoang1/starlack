import { Injectable } from '@nestjs/common';
import type { MessageDto } from './messages.types.js';

export const MESSAGE_EVENTS_PUBLISHER = Symbol('MESSAGE_EVENTS_PUBLISHER');

export interface MessageEventsPublisher {
  publishMessageCreated(message: MessageDto): Promise<void> | void;
}

@Injectable()
export class NoopMessageEventsPublisher implements MessageEventsPublisher {
  publishMessageCreated(): void {}
}
