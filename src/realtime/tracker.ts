import { bus, EVENTS } from '../services/bus';
import { hub } from './hub';
import { computeEta } from './eta';
import { geo } from '../geo/geoStore';
import { getActiveOrdersForRider, getOrderRow } from '../services/repos';
import { logger } from '../core/logger';

/**
 * Bridges domain events to SSE subscribers. Order status changes push a status
 * frame + a fresh ETA; rider pings push a location frame + a fresh ETA to every
 * order that rider is currently carrying.
 */
let started = false;

export function startTracker(): void {
  if (started) return;
  started = true;

  bus.on(EVENTS.ORDER_CHANGED, ({ orderId }: { orderId: string }) => {
    const order = getOrderRow(orderId);
    if (!order) return;
    hub.publish(orderId, 'status', {
      order_id: order.id,
      status: order.status,
      payment_status: order.payment_status,
      rider_id: order.rider_id,
      updated_at: new Date(order.updated_at).toISOString(),
    });
    hub.publish(orderId, 'eta', computeEta(order));
  });

  bus.on(EVENTS.RIDER_LOCATION, ({ riderId }: { riderId: string }) => {
    const point = geo.get(riderId);
    if (!point) return;
    const orders = getActiveOrdersForRider(riderId);
    for (const order of orders) {
      hub.publish(order.id, 'location', {
        order_id: order.id,
        rider_id: riderId,
        lat: point.lat,
        lng: point.lng,
        at: new Date(point.ts).toISOString(),
      });
      hub.publish(order.id, 'eta', computeEta(order));
    }
  });

  logger.info('realtime tracker started');
}
