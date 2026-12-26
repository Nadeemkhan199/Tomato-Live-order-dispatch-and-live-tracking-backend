import { EventEmitter } from 'events';

/**
 * In-process domain event bus. Decouples order mutations from dispatch and
 * realtime concerns so there are no import cycles:
 *
 *   orders  --emit('order.ready')-->  dispatch worker
 *   riders  --emit('rider.location')-> tracker --> SSE subscribers
 */
class Bus extends EventEmitter {}

export const bus = new Bus();
bus.setMaxListeners(0);

export const EVENTS = {
  ORDER_READY: 'order.ready',
  ORDER_CHANGED: 'order.changed',
  ORDER_CANCELLED: 'order.cancelled',
  RIDER_LOCATION: 'rider.location',
  OFFER_CREATED: 'offer.created',
} as const;

export interface OrderChangedPayload {
  orderId: string;
  from: string;
  to: string;
}
