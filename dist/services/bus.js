"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.EVENTS = exports.bus = void 0;
const events_1 = require("events");
/**
 * In-process domain event bus. Decouples order mutations from dispatch and
 * realtime concerns so there are no import cycles:
 *
 *   orders  --emit('order.ready')-->  dispatch worker
 *   riders  --emit('rider.location')-> tracker --> SSE subscribers
 */
class Bus extends events_1.EventEmitter {
}
exports.bus = new Bus();
exports.bus.setMaxListeners(0);
exports.EVENTS = {
    ORDER_READY: 'order.ready',
    ORDER_CHANGED: 'order.changed',
    ORDER_CANCELLED: 'order.cancelled',
    RIDER_LOCATION: 'rider.location',
    OFFER_CREATED: 'offer.created',
};
//# sourceMappingURL=bus.js.map