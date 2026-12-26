"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.hub = void 0;
/**
 * Server-Sent Events hub. Customers (and ops) subscribe to an order channel and
 * receive rider location, status and ETA updates as they happen. Kept as a
 * simple in-process fan-out because the whole system is one deployable.
 */
class Hub {
    constructor() {
        this.channels = new Map();
    }
    subscribe(orderId, res) {
        let set = this.channels.get(orderId);
        if (!set) {
            set = new Set();
            this.channels.set(orderId, set);
        }
        set.add(res);
        return () => this.unsubscribe(orderId, res);
    }
    unsubscribe(orderId, res) {
        const set = this.channels.get(orderId);
        if (!set)
            return;
        set.delete(res);
        if (set.size === 0)
            this.channels.delete(orderId);
    }
    publish(orderId, event, data) {
        const set = this.channels.get(orderId);
        if (!set || set.size === 0)
            return;
        const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
        for (const res of set) {
            try {
                res.write(frame);
            }
            catch {
                set.delete(res);
            }
        }
    }
    subscriberCount(orderId) {
        return this.channels.get(orderId)?.size ?? 0;
    }
    totalSubscribers() {
        let n = 0;
        for (const set of this.channels.values())
            n += set.size;
        return n;
    }
}
exports.hub = new Hub();
//# sourceMappingURL=hub.js.map