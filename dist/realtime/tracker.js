"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.startTracker = startTracker;
const bus_1 = require("../services/bus");
const hub_1 = require("./hub");
const eta_1 = require("./eta");
const geoStore_1 = require("../geo/geoStore");
const repos_1 = require("../services/repos");
const logger_1 = require("../core/logger");
/**
 * Bridges domain events to SSE subscribers. Order status changes push a status
 * frame + a fresh ETA; rider pings push a location frame + a fresh ETA to every
 * order that rider is currently carrying.
 */
let started = false;
function startTracker() {
    if (started)
        return;
    started = true;
    bus_1.bus.on(bus_1.EVENTS.ORDER_CHANGED, ({ orderId }) => {
        const order = (0, repos_1.getOrderRow)(orderId);
        if (!order)
            return;
        hub_1.hub.publish(orderId, 'status', {
            order_id: order.id,
            status: order.status,
            payment_status: order.payment_status,
            rider_id: order.rider_id,
            updated_at: new Date(order.updated_at).toISOString(),
        });
        hub_1.hub.publish(orderId, 'eta', (0, eta_1.computeEta)(order));
    });
    bus_1.bus.on(bus_1.EVENTS.RIDER_LOCATION, ({ riderId }) => {
        const point = geoStore_1.geo.get(riderId);
        if (!point)
            return;
        const orders = (0, repos_1.getActiveOrdersForRider)(riderId);
        for (const order of orders) {
            hub_1.hub.publish(order.id, 'location', {
                order_id: order.id,
                rider_id: riderId,
                lat: point.lat,
                lng: point.lng,
                at: new Date(point.ts).toISOString(),
            });
            hub_1.hub.publish(order.id, 'eta', (0, eta_1.computeEta)(order));
        }
    });
    logger_1.logger.info('realtime tracker started');
}
//# sourceMappingURL=tracker.js.map