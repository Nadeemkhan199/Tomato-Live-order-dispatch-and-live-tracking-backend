import { config } from '../config';
import { OrderRow } from '../db';
import { db } from '../db';
import { computeEta, EtaResult } from '../realtime/eta';
import { geo } from '../geo/geoStore';
import { getOrderRow, getRestaurantRow, getRiderRow } from './repos';
import { logger } from '../core/logger';

export type DelayReason =
  | 'AWAITING_PAYMENT'
  | 'AWAITING_RESTAURANT'
  | 'RESTAURANT_PREPARING'
  | 'SEARCHING_RIDER'
  | 'NO_RIDER_AVAILABLE'
  | 'RIDER_EN_ROUTE_TO_RESTAURANT'
  | 'RIDER_EN_ROUTE_TO_CUSTOMER'
  | 'RIDER_DELAYED'
  | 'DELIVERED'
  | 'CANCELLED'
  | 'UNKNOWN';

export interface DelayClassification {
  reason: DelayReason;
  label: string;
  explanation: string;
  evidence: Record<string, unknown>;
}

const LABELS: Record<DelayReason, string> = {
  AWAITING_PAYMENT: 'Waiting for payment',
  AWAITING_RESTAURANT: 'Waiting for restaurant to accept',
  RESTAURANT_PREPARING: 'Restaurant is preparing the food',
  SEARCHING_RIDER: 'Searching for a nearby rider',
  NO_RIDER_AVAILABLE: 'No rider available nearby',
  RIDER_EN_ROUTE_TO_RESTAURANT: 'Rider is on the way to the restaurant',
  RIDER_EN_ROUTE_TO_CUSTOMER: 'Rider is on the way to you',
  RIDER_DELAYED: 'Rider is running slower than expected',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
  UNKNOWN: 'Unknown',
};

function minutes(ms: number): number {
  return Math.round((ms / 60000) * 10) / 10;
}

/** Deterministic delay classifier used both for support answers and ops. */
export function classifyDelay(order: OrderRow, at: number = Date.now()): DelayClassification {
  const eta = computeEta(order);
  const sincePlaced = order.placed_at ? minutes(at - order.placed_at) : null;
  const sinceReady = order.ready_at ? minutes(at - order.ready_at) : null;
  const sincePickedUp = order.picked_up_at ? minutes(at - order.picked_up_at) : null;

  const evidence: Record<string, unknown> = {
    status: order.status,
    payment_status: order.payment_status,
    minutes_since_placed: sincePlaced,
    minutes_since_ready: sinceReady,
    minutes_since_picked_up: sincePickedUp,
    eta_seconds: eta.eta_seconds,
    rider_id: order.rider_id,
  };

  let reason: DelayReason = 'UNKNOWN';

  switch (order.status) {
    case 'PLACED':
      reason = order.payment_status !== 'paid' ? 'AWAITING_PAYMENT' : 'AWAITING_RESTAURANT';
      break;
    case 'ACCEPTED':
      reason = 'RESTAURANT_PREPARING';
      break;
    case 'READY':
      if (!order.rider_id) {
        reason = sinceReady !== null && sinceReady > 1 ? 'NO_RIDER_AVAILABLE' : 'SEARCHING_RIDER';
      } else {
        reason = 'RIDER_EN_ROUTE_TO_RESTAURANT';
      }
      break;
    case 'PICKED_UP':
      reason = eta.eta_seconds !== null && eta.eta_seconds > 20 * 60 ? 'RIDER_DELAYED' : 'RIDER_EN_ROUTE_TO_CUSTOMER';
      break;
    case 'DELIVERED':
      reason = 'DELIVERED';
      break;
    case 'CANCELLED':
      reason = 'CANCELLED';
      break;
  }

  return { reason, label: LABELS[reason], explanation: explain(reason, evidence), evidence };
}

function explain(reason: DelayReason, evidence: Record<string, unknown>): string {
  switch (reason) {
    case 'AWAITING_PAYMENT':
      return 'The order has not been paid yet, so the restaurant cannot accept it.';
    case 'AWAITING_RESTAURANT':
      return 'Payment is confirmed and the order is waiting for the restaurant to accept it.';
    case 'RESTAURANT_PREPARING':
      return 'The restaurant has accepted the order and is preparing the food.';
    case 'SEARCHING_RIDER':
      return 'The food is ready and we are matching the nearest available rider.';
    case 'NO_RIDER_AVAILABLE':
      return `The food has been ready for about ${evidence.minutes_since_ready} minutes but no rider is currently available nearby.`;
    case 'RIDER_EN_ROUTE_TO_RESTAURANT':
      return 'A rider is assigned and is on the way to pick up the food.';
    case 'RIDER_EN_ROUTE_TO_CUSTOMER':
      return 'The rider has picked up the food and is on the way to you.';
    case 'RIDER_DELAYED':
      return 'The rider is moving slower than expected (likely traffic or distance).';
    case 'DELIVERED':
      return 'The order was delivered.';
    case 'CANCELLED':
      return 'The order was cancelled.';
    default:
      return 'No delay information is available for this order.';
  }
}

// ---- Tool layer (the only things allowed to source order facts) ------------

export interface SupportTools {
  get_order(orderId: string): OrderRow | undefined;
  get_order_eta(orderId: string): EtaResult | null;
  get_rider_position(orderId: string): { rider_id: string; lat: number; lng: number; at: string } | null;
  classify_delay(orderId: string): DelayClassification | null;
}

export const supportTools: SupportTools = {
  get_order: (orderId) => getOrderRow(orderId),
  get_order_eta: (orderId) => {
    const order = getOrderRow(orderId);
    return order ? computeEta(order) : null;
  },
  get_rider_position: (orderId) => {
    const order = getOrderRow(orderId);
    if (!order || !order.rider_id) return null;
    const p = geo.get(order.rider_id);
    if (!p) return null;
    return { rider_id: p.id, lat: p.lat, lng: p.lng, at: new Date(p.ts).toISOString() };
  },
  classify_delay: (orderId) => {
    const order = getOrderRow(orderId);
    return order ? classifyDelay(order) : null;
  },
};

// ---- Grounded answering ----------------------------------------------------

export interface SupportAnswer {
  answer: string;
  grounded: true;
  order_id: string | null;
  status: string | null;
  delay_reason: DelayReason | null;
  eta_seconds: number | null;
  tools_used: string[];
  data: Record<string, unknown> | null;
}

function findLatestActiveOrderId(customerId: string): string | undefined {
  const row = db
    .prepare(
      `SELECT id FROM orders WHERE customer_id = ? AND status NOT IN ('DELIVERED','CANCELLED')
       ORDER BY placed_at DESC LIMIT 1`,
    )
    .get(customerId) as { id: string } | undefined;
  return row?.id;
}

function fmtMinutes(etaSeconds: number | null): string {
  if (etaSeconds === null) return 'unknown';
  const m = Math.max(0, Math.round(etaSeconds / 60));
  return `${m} minute${m === 1 ? '' : 's'}`;
}

/**
 * Answer a customer question strictly from order data via tools. Every sentence
 * is derived from a tool result; the assistant never fabricates a status.
 */
export function answerSupportQuestion(
  question: string,
  opts: { orderId?: string; customerId?: string } = {},
): SupportAnswer {
  const q = (question || '').toLowerCase();
  const toolsUsed: string[] = [];

  let orderId = opts.orderId;
  if (!orderId && opts.customerId) orderId = findLatestActiveOrderId(opts.customerId);

  if (!orderId) {
    return {
      answer:
        'I can look up a live order for you. Share the order id, or ask after you have placed an order.',
      grounded: true,
      order_id: null,
      status: null,
      delay_reason: null,
      eta_seconds: null,
      tools_used: toolsUsed,
      data: null,
    };
  }

  const order = supportTools.get_order(orderId);
  toolsUsed.push('get_order');
  if (!order) {
    return {
      answer: `I could not find order ${orderId}. No order with that id exists.`,
      grounded: true,
      order_id: orderId,
      status: null,
      delay_reason: null,
      eta_seconds: null,
      tools_used: toolsUsed,
      data: null,
    };
  }

  const eta = supportTools.get_order_eta(orderId);
  toolsUsed.push('get_order_eta');
  const riderPos = supportTools.get_rider_position(orderId);
  toolsUsed.push('get_rider_position');
  const delay = supportTools.classify_delay(orderId);
  toolsUsed.push('classify_delay');

  const wantsDelay = /late|delay|why|slow|took|taking|stuck|long/.test(q);

  const parts: string[] = [];
  parts.push(`Your order ${orderId} is currently ${order.status}.`);

  if (order.status === 'CANCELLED') {
    parts.push(`It was cancelled${order.cancel_reason ? ` (${order.cancel_reason})` : ''}.`);
  } else if (order.status === 'DELIVERED') {
    parts.push('It has been delivered.');
  } else if (order.payment_status !== 'paid' && order.status === 'PLACED') {
    parts.push('Payment has not been completed yet, so the restaurant has not accepted it.');
  } else if (!order.rider_id) {
    parts.push(
      order.status === 'READY'
        ? 'The food is ready and we are matching the nearest available rider.'
        : 'We are waiting for the restaurant to accept the order.',
    );
  } else {
    const stage =
      eta?.stage === 'EN_ROUTE_TO_CUSTOMER'
        ? 'on the way to you'
        : 'heading to the restaurant to pick up the food';
    parts.push(`Rider ${order.rider_id} is ${stage}.`);
    if (riderPos) parts.push(`The rider's last known position is ${riderPos.lat.toFixed(4)}, ${riderPos.lng.toFixed(4)}.`);
    parts.push(`Estimated arrival in about ${fmtMinutes(eta?.eta_seconds ?? null)}.`);
  }

  if (wantsDelay && delay) {
    parts.push(`Reason: ${delay.label} — ${delay.explanation}`);
  }

  const answer = parts.join(' ');

  return {
    answer,
    grounded: true,
    order_id: orderId,
    status: order.status,
    delay_reason: delay?.reason ?? null,
    eta_seconds: eta?.eta_seconds ?? null,
    tools_used: toolsUsed,
    data: {
      order: {
        id: order.id,
        status: order.status,
        payment_status: order.payment_status,
        rider_id: order.rider_id,
      },
      eta,
      rider_position: riderPos,
      delay,
    },
  };
}

/** Optional LLM phrasing. Grounded answers work fully without any API key. */
export async function phraseWithLlm(answer: string): Promise<string> {
  if (!config.openaiApiKey) return answer;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);
    const res = await fetch(`${config.openaiBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.openaiApiKey}` },
      body: JSON.stringify({
        model: config.openaiModel,
        messages: [
          {
            role: 'system',
            content:
              'Rewrite the support message in a friendly tone. Do NOT add or change any facts, order states, times or rider details.',
          },
          { role: 'user', content: answer },
        ],
        temperature: 0.2,
      }),
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (!res.ok) return answer;
    const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return json.choices?.[0]?.message?.content?.trim() || answer;
  } catch (e) {
    logger.debug('LLM phrasing skipped', e instanceof Error ? e.message : e);
    return answer;
  }
}
