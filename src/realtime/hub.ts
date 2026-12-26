import { Response } from 'express';

export type SseEvent = { event: string; data: unknown };

/**
 * Server-Sent Events hub. Customers (and ops) subscribe to an order channel and
 * receive rider location, status and ETA updates as they happen. Kept as a
 * simple in-process fan-out because the whole system is one deployable.
 */
class Hub {
  private channels = new Map<string, Set<Response>>();

  subscribe(orderId: string, res: Response): () => void {
    let set = this.channels.get(orderId);
    if (!set) {
      set = new Set();
      this.channels.set(orderId, set);
    }
    set.add(res);
    return () => this.unsubscribe(orderId, res);
  }

  unsubscribe(orderId: string, res: Response): void {
    const set = this.channels.get(orderId);
    if (!set) return;
    set.delete(res);
    if (set.size === 0) this.channels.delete(orderId);
  }

  publish(orderId: string, event: string, data: unknown): void {
    const set = this.channels.get(orderId);
    if (!set || set.size === 0) return;
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of set) {
      try {
        res.write(frame);
      } catch {
        set.delete(res);
      }
    }
  }

  subscriberCount(orderId: string): number {
    return this.channels.get(orderId)?.size ?? 0;
  }

  totalSubscribers(): number {
    let n = 0;
    for (const set of this.channels.values()) n += set.size;
    return n;
  }
}

export const hub = new Hub();
