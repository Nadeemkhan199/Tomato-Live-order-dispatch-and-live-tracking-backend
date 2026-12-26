import { config } from '../config';
import { db, OrderRow, RestaurantRow } from '../db';
import { haversineMeters, geo } from '../geo/geoStore';

export type EtaStage =
  | 'AWAITING_RIDER'
  | 'EN_ROUTE_TO_RESTAURANT'
  | 'EN_ROUTE_TO_CUSTOMER'
  | 'COMPLETED'
  | 'UNKNOWN';

export interface EtaResult {
  order_id: string;
  stage: EtaStage;
  eta_seconds: number | null;
  eta_at: string | null;
  distance_m: number | null;
  rider: { id: string; lat: number; lng: number; updated_at: string } | null;
  updated_at: string;
}

const PICKUP_HANDLING_SECONDS = 60;

function getRestaurant(id: string): RestaurantRow | undefined {
  return db.prepare('SELECT * FROM restaurants WHERE id = ?').get(id) as RestaurantRow | undefined;
}

function speedMps(): number {
  return (config.riderSpeedKmh * 1000) / 3600;
}

/**
 * Deterministic ETA: simple route distance (rider -> restaurant -> customer)
 * divided by an average speed, plus a fixed handling buffer while the rider is
 * still travelling to the restaurant. Recomputed on every rider ping.
 */
export function computeEta(order: OrderRow): EtaResult {
  const updated = new Date().toISOString();

  if (order.status === 'DELIVERED') {
    return { order_id: order.id, stage: 'COMPLETED', eta_seconds: 0, eta_at: updated, distance_m: 0, rider: null, updated_at: updated };
  }
  if (order.status === 'CANCELLED') {
    return { order_id: order.id, stage: 'UNKNOWN', eta_seconds: null, eta_at: null, distance_m: null, rider: null, updated_at: updated };
  }

  const point = order.rider_id ? geo.get(order.rider_id) : undefined;
  const rider = point
    ? { id: point.id, lat: point.lat, lng: point.lng, updated_at: new Date(point.ts).toISOString() }
    : null;

  if (!order.rider_id) {
    return { order_id: order.id, stage: 'AWAITING_RIDER', eta_seconds: null, eta_at: null, distance_m: null, rider: null, updated_at: updated };
  }

  const restaurant = getRestaurant(order.restaurant_id);
  const speed = speedMps();
  const riderLat = point?.lat ?? restaurant?.lat ?? order.delivery_lat;
  const riderLng = point?.lng ?? restaurant?.lng ?? order.delivery_lng;

  let distance = 0;
  let buffer = 0;
  let stage: EtaStage;

  if (order.status === 'PICKED_UP') {
    distance = haversineMeters(riderLat, riderLng, order.delivery_lat, order.delivery_lng);
    stage = 'EN_ROUTE_TO_CUSTOMER';
  } else {
    // READY / ACCEPTED with a rider: rider -> restaurant -> customer.
    const toRestaurant = restaurant
      ? haversineMeters(riderLat, riderLng, restaurant.lat, restaurant.lng)
      : 0;
    const toCustomer = restaurant
      ? haversineMeters(restaurant.lat, restaurant.lng, order.delivery_lat, order.delivery_lng)
      : haversineMeters(riderLat, riderLng, order.delivery_lat, order.delivery_lng);
    distance = toRestaurant + toCustomer;
    buffer = PICKUP_HANDLING_SECONDS;
    stage = 'EN_ROUTE_TO_RESTAURANT';
  }

  const etaSeconds = Math.max(0, Math.round(distance / speed + buffer));
  return {
    order_id: order.id,
    stage,
    eta_seconds: etaSeconds,
    eta_at: new Date(Date.now() + etaSeconds * 1000).toISOString(),
    distance_m: Math.round(distance),
    rider,
    updated_at: updated,
  };
}
