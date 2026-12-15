import type { ReactionUpdateEvent } from './reactions.types.js';

export const REACTION_EVENTS_PUBLISHER = Symbol('REACTION_EVENTS_PUBLISHER');

export interface ReactionEventsPublisher {
  publishReactionUpdated(event: ReactionUpdateEvent): void;
}
