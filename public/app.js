'use strict';

/**
 * Tomato Live ops dashboard.
 * Talks to the same backend that serves this file: provisions actors via the
 * eval hook, places + pays + readies orders, runs browser-side rider agents
 * (location pings + offer accept + delivery), and subscribes to the SSE track
 * stream for the selected order.
 */

const WEBHOOK_SECRET = 'whsec_aiopen_r2_test'; // test secret published in the brief
const CENTER = { lat: 12.9716, lng: 77.5946 };
const SPAN = 0.06; // degrees covered by the map viewport

const $ = (id) => document.getElementById(id);
const el = {
  health: $('health'), nRiders: $('nRiders'), nRestaurants: $('nRestaurants'), nCustomers: $('nCustomers'),
  provision: $('provision'), newOrder: $('newOrder'), auto: $('auto'), motion: $('motion'),
  fleetInfo: $('fleetInfo'), orderList: $('orderList'), orderCount: $('orderCount'),
  map: $('map'), mapNote: $('mapNote'), trackSub: $('trackSub'), trackBody: $('trackBody'), toast: $('toast'),
  lgRiders: $('lgRiders'), lgRests: $('lgRests'), lgDrops: $('lgDrops'), fitMap: $('fitMap'),
};

const state = {
  riders: [], restaurants: [], customers: [],
  orders: new Map(),
  trails: new Map(), // riderId -> [{lat,lng}] recent path
  selected: null,
  stream: null,
  ridersLive: false,
  auto: false,
  autoTimer: null,
  log: [],
};

// Map rendering mode: 'google' when a Maps JS key is configured and loads,
// otherwise 'svg' (the zero-dependency canvas fallback).
const mapState = { mode: 'none', svg: null, g: { map: null, shapes: [] } };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = () => (Math.random() - 0.5) * SPAN;
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const short = (id) => String(id).slice(0, 8);

/* ------------------------------- HTTP ------------------------------- */
async function api(path, { method = 'GET', token, body, raw, headers } = {}) {
  const h = Object.assign({}, headers);
  if (token) h.Authorization = `Bearer ${token}`;
  let payload;
  if (raw !== undefined) payload = raw;
  else if (body !== undefined) { payload = JSON.stringify(body); h['Content-Type'] = 'application/json'; }

  const res = await fetch(path, { method, headers: h, body: payload });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const msg = (data && data.error && data.error.message) || `${res.status} ${res.statusText}`;
    throw new Error(msg);
  }
  return data;
}

async function signWebhook(rawBody) {
  const t = Math.floor(Date.now() / 1000);
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(WEBHOOK_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`${t}.${rawBody}`));
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `t=${t},v1=${hex}`;
}

async function pay(orderId, amount) {
  const raw = JSON.stringify({ id: `evt_${crypto.randomUUID()}`, type: 'payment.succeeded', data: { order_id: orderId, amount } });
  const sig = await signWebhook(raw);
  await api('/api/payments/webhook', { method: 'POST', headers: { 'X-Signature': sig, 'Content-Type': 'application/json' }, raw });
}

/* ------------------------------ Actors ------------------------------ */
async function provision() {
  el.provision.disabled = true;
  try {
    const a = await api('/api/eval/actors', {
      method: 'POST',
      body: {
        riders: +el.nRiders.value, restaurants: +el.nRestaurants.value, customers: +el.nCustomers.value,
        near: CENTER, rider_capacity: 2,
      },
    });
    state.riders = a.riders.map((r) => ({
      ...r,
      pos: { lat: r.lat ?? CENTER.lat + rnd(), lng: r.lng ?? CENTER.lng + rnd() },
      target: null,
    }));
    state.restaurants = a.restaurants.map((r) => ({
      id: r.id, token: r.token, lat: r.lat ?? CENTER.lat, lng: r.lng ?? CENTER.lng,
    }));
    state.customers = a.customers;
    state.trails = new Map();
    el.fleetInfo.textContent = `${state.riders.length} riders · ${state.restaurants.length} restaurants · ${state.customers.length} customers`;
    el.newOrder.disabled = false;
    el.auto.disabled = false;
    el.motion.disabled = false;
    startRiders();
    render();
    fitMap();
    toast(`Provisioned ${state.riders.length} riders, ${state.restaurants.length} restaurants.`);
  } catch (e) {
    toast(`Provision failed: ${e.message}`);
  } finally {
    el.provision.disabled = false;
  }
}

async function newOrder() {
  el.newOrder.disabled = true;
  try {
    const customer = pick(state.customers);
    const restaurant = pick(state.restaurants);
    const delivery = { lat: CENTER.lat + rnd() * 0.8, lng: CENTER.lng + rnd() * 0.8 };

    const created = await api('/api/orders', {
      method: 'POST',
      token: customer.token,
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: { restaurant_id: restaurant.id, items: [{ name: 'Pizza', qty: 1, price_cents: 40000 + Math.floor(Math.random() * 10000) }], delivery },
    });
    await pay(created.id, created.total);
    await api(`/api/orders/${created.id}/status`, { method: 'POST', token: restaurant.token, body: { status: 'ACCEPTED' } });
    await api(`/api/orders/${created.id}/status`, { method: 'POST', token: restaurant.token, body: { status: 'READY' } });

    state.orders.set(created.id, {
      ...created, delivery, restaurant, customerToken: customer.token, restaurantToken: restaurant.token,
      rider_id: null, updated: Date.now(),
    });
    render();
    selectOrder(created.id);
    fitMap();
    toast(`Order ${short(created.id)} is READY — dispatching to a rider…`);
  } catch (e) {
    toast(`New order failed: ${e.message}`);
  } finally {
    el.newOrder.disabled = false;
  }
}

/* --------------------------- Rider agents --------------------------- */
function startRiders() {
  if (state.ridersLive) return;
  state.ridersLive = true;
  el.motion.classList.add('on');
  el.motion.textContent = '⏸ Riders live';
  for (const r of state.riders) riderLoop(r);
}

function stopRiders() {
  state.ridersLive = false;
  el.motion.classList.remove('on');
  el.motion.textContent = '▶ Riders live';
}

async function riderLoop(rider) {
  while (state.ridersLive) {
    await ping(rider);
    rider.pos.lat += rnd() * 0.05;
    rider.pos.lng += rnd() * 0.05;
    pushTrail(rider.id, rider.pos);

    const res = await api(`/api/riders/${rider.id}/offers`, { token: rider.token }).catch(() => null);
    const offer = res && res.offers && res.offers[0];
    if (offer) { await handleOffer(rider, offer); continue; }

    renderMap();
    await sleep(2500);
  }
}

async function handleOffer(rider, offer) {
  const acc = await api(`/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, { method: 'POST', token: rider.token }).catch(() => null);
  if (!acc) return;
  addLog(`${short(offer.order_id)} → rider ${short(rider.id)} accepted`);

  const orderId = offer.order_id;
  const local = state.orders.get(orderId);
  if (local) { local.status = 'PICKED_UP'; local.rider_id = rider.id; local.updated = Date.now(); }
  rider.target = (local && local.delivery) || { lat: CENTER.lat + rnd(), lng: CENTER.lng + rnd() };

  await api(`/api/orders/${orderId}/status`, { method: 'POST', token: rider.token, body: { status: 'PICKED_UP' } }).catch(() => {});
  for (let i = 0; i < 7 && state.ridersLive; i++) {
    await ping(rider);
    moveToward(rider.pos, rider.target, 0.3);
    pushTrail(rider.id, rider.pos);
    renderMap();
    await sleep(700);
  }
  await api(`/api/orders/${orderId}/status`, { method: 'POST', token: rider.token, body: { status: 'DELIVERED' } }).catch(() => {});
  if (local) { local.status = 'DELIVERED'; local.updated = Date.now(); }
  addLog(`${short(orderId)} delivered`);
  rider.target = null;
  renderOrders();
}

function moveToward(pos, target, frac) {
  pos.lat += (target.lat - pos.lat) * frac;
  pos.lng += (target.lng - pos.lng) * frac;
}

function ping(rider) {
  return api(`/api/riders/${rider.id}/location`, { method: 'POST', token: rider.token, body: { lat: rider.pos.lat, lng: rider.pos.lng } }).catch(() => undefined);
}

/* ------------------------------ Tracking ---------------------------- */
function selectOrder(id) {
  state.selected = id;
  state.log = [];
  renderOrders();
  renderTrack();
  subscribe(id);
}

async function subscribe(orderId) {
  if (state.stream) { state.stream.abort(); state.stream = null; }
  const local = state.orders.get(orderId);
  const ctrl = new AbortController();
  state.stream = ctrl;
  el.trackSub.textContent = `order ${short(orderId)}`;

  try {
    const res = await fetch(`/api/orders/${orderId}/track`, {
      headers: local && local.customerToken ? { Authorization: `Bearer ${local.customerToken}` } : {},
      signal: ctrl.signal,
    });
    if (!res.ok || !res.body) throw new Error(`${res.status}`);

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        handleFrame(orderId, chunk);
      }
    }
  } catch (e) {
    if (e.name !== 'AbortError') addLog(`track stream closed (${e.message})`);
    renderTrack();
  }
}

function handleFrame(orderId, chunk) {
  if (state.selected !== orderId) return;
  let event = 'message';
  let data = '';
  for (const line of chunk.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) data += line.slice(5).trim();
  }
  if (!data) return;
  let payload;
  try { payload = JSON.parse(data); } catch { return; }

  if (payload.order && state.orders.has(orderId)) {
    const local = state.orders.get(orderId);
    Object.assign(local, {
      status: payload.order.status,
      rider_id: payload.order.rider_id,
      total: payload.order.total ?? local.total,
      updated: Date.now(),
    });
    renderOrders();
  }
  // Snapshot sends { order, eta }; location/eta frames carry { stage, eta_seconds }.
  const eta = payload.eta || payload;
  if (state.orders.has(orderId) && (eta.stage || eta.eta_seconds != null)) {
    const local = state.orders.get(orderId);
    if (eta.stage) local.stage = eta.stage;
    if (eta.eta_seconds != null) local.eta_seconds = eta.eta_seconds;
  }
  addLog(`${event}: ${summarize(payload)}`);
  renderTrack();
}

function summarize(p) {
  const eta = p.eta || p;
  if (eta.stage) return `${eta.stage}${eta.eta_seconds != null ? ` · eta ${Math.round(eta.eta_seconds)}s` : ''}`;
  if (p.status) return p.status;
  if (p.order && p.order.status) return p.order.status;
  if (p.lat != null) return `rider @ ${p.lat.toFixed(4)}, ${p.lng.toFixed(4)}`;
  return 'event';
}

function addLog(line) {
  state.log.unshift(`${new Date().toLocaleTimeString()}  ${line}`);
  state.log = state.log.slice(0, 40);
}

/* ------------------------------- Render ----------------------------- */
function render() { renderOrders(); renderMap(); renderTrack(); }

function renderOrders() {
  el.orderCount.textContent = String(state.orders.size);
  if (state.orders.size === 0) {
    el.orderList.innerHTML = '<p class="muted empty">Place an order to begin.</p>';
    return;
  }
  const rows = [...state.orders.entries()].reverse();
  el.orderList.innerHTML = rows.map(([id, o]) => `
    <div class="order-card ${state.selected === id ? 'sel' : ''}" data-id="${id}">
      <span class="oid">${short(id)}</span>
      <span class="badge ${o.status}">${o.status}</span>
      <span class="meta">₹${(o.total / 100).toFixed(2)}${o.rider_id ? ` · rider ${short(o.rider_id)}` : ''}</span>
    </div>`).join('');
  el.orderList.querySelectorAll('.order-card').forEach((c) =>
    c.addEventListener('click', () => selectOrder(c.dataset.id)));
}

/* --------------------------- Map (Google / SVG) --------------------- */
// A muted, map-matched dark style so the Google basemap sits inside the UI.
const GOOGLE_MAP_STYLE = [
  { elementType: 'geometry', stylers: [{ color: '#1b2330' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#8b94a3' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#12151b' }] },
  { featureType: 'administrative', elementType: 'geometry', stylers: [{ color: '#2a2f3a' }] },
  { featureType: 'poi', elementType: 'labels', stylers: [{ visibility: 'off' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#262c37' }] },
  { featureType: 'road', elementType: 'labels.text.fill', stylers: [{ color: '#6b7280' }] },
  { featureType: 'transit', stylers: [{ visibility: 'off' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#101720' }] },
];

const STATUS_COLOR = {
  PLACED: '#8b94a3', ACCEPTED: '#6bc6ff', READY: '#f6c445',
  PICKED_UP: '#2ecc71', DELIVERED: '#2ecc71', CANCELLED: '#ef5350',
};

const trailOf = (id) => state.trails.get(id) || [];

function pushTrail(id, pos) {
  let t = state.trails.get(id);
  if (!t) { t = []; state.trails.set(id, t); }
  t.push({ lat: pos.lat, lng: pos.lng });
  if (t.length > 24) t.shift();
}

/** The full set of things the map visualizes, assembled once per frame. */
function buildScene() {
  const deliveries = [];
  for (const [id, o] of state.orders) {
    if (!o.delivery) continue;
    deliveries.push({
      id, status: o.status, delivery: o.delivery,
      rider: o.rider_id ? state.riders.find((r) => r.id === o.rider_id) : null,
      eta: o.eta_seconds, selected: id === state.selected,
    });
  }
  return { restaurants: state.restaurants, riders: state.riders, deliveries };
}

function initSvgMap() {
  mapState.mode = 'svg';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  el.map.appendChild(svg);
  mapState.svg = svg;
}

function loadGoogleMaps(key) {
  return new Promise((resolve, reject) => {
    window.__tomatoMapsReady = () => resolve();
    const s = document.createElement('script');
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&callback=__tomatoMapsReady&loading=async&v=weekly`;
    s.async = true;
    s.onerror = () => reject(new Error('Google Maps script failed to load'));
    document.head.appendChild(s);
    setTimeout(() => reject(new Error('Google Maps load timed out')), 15000);
  });
}

function initGoogleMap() {
  mapState.mode = 'google';
  mapState.g.map = new google.maps.Map(el.map, {
    center: CENTER,
    zoom: 13,
    styles: GOOGLE_MAP_STYLE,
    mapTypeControl: false,
    streetViewControl: false,
    fullscreenControl: false,
  });
}

/**
 * Google Maps renderer. Shapes are pooled by key and updated in place each
 * frame, so the live view stays smooth and keyless of DOM churn.
 */
function renderGoogleMap() {
  const g = mapState.g;
  if (!g.map || typeof google === 'undefined' || !google.maps) return;
  const scene = buildScene();
  const pool = g.pool || (g.pool = new Map());
  const used = new Set();
  const obtain = (key, make) => {
    let s = pool.get(key);
    if (!s) { s = make(); s.setMap(g.map); pool.set(key, s); }
    used.add(key);
    return s;
  };

  // Hubs (restaurants).
  for (const r of scene.restaurants) {
    obtain(`hub:${r.id}`, () => new google.maps.Circle({ strokeColor: '#ff9f43', strokeOpacity: 0.9, strokeWeight: 1 }))
      .setOptions({ center: { lat: r.lat, lng: r.lng }, radius: 60, fillColor: '#ff9f43', fillOpacity: 0.45, zIndex: 2 });
  }

  // Rider trails (recent path).
  for (const r of scene.riders) {
    const trail = trailOf(r.id);
    if (trail.length > 1) {
      obtain(`trail:${r.id}`, () => new google.maps.Polyline({ strokeColor: '#4ea1ff', strokeOpacity: 0.22, strokeWeight: 2, zIndex: 1 }))
        .setPath(trail);
    }
  }

  // Riders.
  for (const r of scene.riders) {
    obtain(`rider:${r.id}`, () => new google.maps.Circle({ strokeColor: '#0f1115', strokeWeight: 1 }))
      .setOptions({ center: { lat: r.pos.lat, lng: r.pos.lng }, radius: 45, fillColor: '#4ea1ff', fillOpacity: 0.9, zIndex: 4 });
  }

  // Deliveries: a colored ring at the drop-off + route from the assigned rider.
  for (const d of scene.deliveries) {
    const color = STATUS_COLOR[d.status] || '#8b94a3';
    const dim = d.status === 'DELIVERED' || d.status === 'CANCELLED';
    obtain(`drop:${d.id}`, () => new google.maps.Circle({ strokeWeight: 2 }))
      .setOptions({
        center: d.delivery,
        radius: d.selected ? 110 : 80,
        fillColor: color,
        fillOpacity: dim ? 0.08 : 0.22,
        strokeColor: d.selected ? '#ffffff' : color,
        strokeOpacity: dim ? 0.5 : 1,
        zIndex: d.selected ? 6 : 5,
      });
    if (d.rider) {
      obtain(`route:${d.id}`, () => new google.maps.Polyline({ strokeOpacity: 0.85, strokeWeight: 2, zIndex: 3 }))
        .setOptions({ path: [{ lat: d.rider.pos.lat, lng: d.rider.pos.lng }, d.delivery], strokeColor: color });
    }
  }

  for (const [k, s] of pool) if (!used.has(k)) { s.setMap(null); pool.delete(k); }
}

function renderSvgMap() {
  if (!mapState.svg) return;
  const scene = buildScene();

  // Auto-fit: derive bounds from every point we're about to draw.
  const pts = [];
  for (const r of scene.restaurants) pts.push([r.lat, r.lng]);
  for (const r of scene.riders) { pts.push([r.pos.lat, r.pos.lng]); for (const t of trailOf(r.id)) pts.push([t.lat, t.lng]); }
  for (const d of scene.deliveries) { pts.push([d.delivery.lat, d.delivery.lng]); if (d.rider) pts.push([d.rider.pos.lat, d.rider.pos.lng]); }

  let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
  for (const [a, o] of pts) {
    minLat = Math.min(minLat, a); maxLat = Math.max(maxLat, a);
    minLng = Math.min(minLng, o); maxLng = Math.max(maxLng, o);
  }
  if (!isFinite(minLat)) { minLat = CENTER.lat - 0.03; maxLat = CENTER.lat + 0.03; minLng = CENTER.lng - 0.03; maxLng = CENTER.lng + 0.03; }
  const padLat = Math.max((maxLat - minLat) * 0.15, 0.004);
  const padLng = Math.max((maxLng - minLng) * 0.15, 0.004);
  minLat -= padLat; maxLat += padLat; minLng -= padLng; maxLng += padLng;
  const proj = (lat, lng) => ({
    x: ((lng - minLng) / (maxLng - minLng)) * 100,
    y: (1 - (lat - minLat) / (maxLat - minLat)) * 100,
  });

  const parts = [];
  for (let i = 10; i < 100; i += 10) {
    parts.push(`<line x1="0" y1="${i}" x2="100" y2="${i}" stroke="#222833" stroke-width="0.12"/>`);
    parts.push(`<line x1="${i}" y1="0" x2="${i}" y2="100" stroke="#222833" stroke-width="0.12"/>`);
  }
  // trails
  for (const r of scene.riders) {
    const trail = trailOf(r.id);
    if (trail.length > 1) {
      const d = trail.map((p) => { const q = proj(p.lat, p.lng); return `${q.x.toFixed(2)},${q.y.toFixed(2)}`; }).join(' ');
      parts.push(`<polyline points="${d}" fill="none" stroke="#4ea1ff" stroke-width="0.2" opacity="0.35"/>`);
    }
  }
  // routes (rider -> drop-off)
  for (const d of scene.deliveries) {
    if (!d.rider) continue;
    const a = proj(d.rider.pos.lat, d.rider.pos.lng), b = proj(d.delivery.lat, d.delivery.lng);
    parts.push(`<line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="${STATUS_COLOR[d.status] || '#8b94a3'}" stroke-width="0.25" stroke-dasharray="1 1"/>`);
  }
  // hubs
  for (const r of scene.restaurants) {
    const p = proj(r.lat, r.lng);
    parts.push(`<rect x="${(p.x - 1).toFixed(2)}" y="${(p.y - 1).toFixed(2)}" width="2" height="2" fill="#ff9f43" opacity="0.9"/>`);
  }
  // riders
  for (const r of scene.riders) {
    const p = proj(r.pos.lat, r.pos.lng);
    parts.push(`<circle cx="${p.x.toFixed(2)}" cy="${p.y.toFixed(2)}" r="1" fill="#4ea1ff"/>`);
  }
  // deliveries
  for (const d of scene.deliveries) {
    const p = proj(d.delivery.lat, d.delivery.lng);
    const color = STATUS_COLOR[d.status] || '#8b94a3';
    const dim = d.status === 'DELIVERED' || d.status === 'CANCELLED';
    parts.push(`<circle cx="${p.x.toFixed(2)}" cy="${p.y.toFixed(2)}" r="${d.selected ? 1.8 : 1.3}" fill="none" stroke="${d.selected ? '#fff' : color}" stroke-width="0.4" opacity="${dim ? 0.5 : 1}"/>`);
    parts.push(`<circle cx="${p.x.toFixed(2)}" cy="${p.y.toFixed(2)}" r="0.45" fill="${color}" opacity="${dim ? 0.5 : 1}"/>`);
  }
  mapState.svg.innerHTML = parts.join('');
}

function renderMap() {
  el.lgRiders.textContent = String(state.riders.length);
  el.lgRests.textContent = String(state.restaurants.length);
  el.lgDrops.textContent = String([...state.orders.values()].filter((o) => o.status !== 'CANCELLED').length);
  if (mapState.mode === 'google') renderGoogleMap();
  else if (mapState.mode === 'svg') renderSvgMap();
}

function fitMap() {
  const g = mapState.g;
  if (mapState.mode !== 'google' || !g.map) { renderMap(); return; }
  const b = new google.maps.LatLngBounds();
  let n = 0;
  for (const r of state.restaurants) { b.extend({ lat: r.lat, lng: r.lng }); n++; }
  for (const r of state.riders) { b.extend(r.pos); n++; }
  for (const o of state.orders.values()) { if (o.delivery) { b.extend(o.delivery); n++; } }
  if (n === 0) { g.map.setCenter(CENTER); g.map.setZoom(13); return; }
  if (n === 1) { g.map.setCenter(b.getCenter()); g.map.setZoom(15); return; }
  g.map.fitBounds(b, 70);
}

function showMapNote(text) {
  el.mapNote.textContent = text || '';
  el.mapNote.classList.toggle('show', !!text);
}

function renderTrack() {
  const id = state.selected;
  const o = id && state.orders.get(id);
  if (!o) {
    el.trackBody.innerHTML = '<p class="muted empty">Click an order to subscribe to its SSE stream.</p>';
    return;
  }
  const stage = o.stage || (o.status === 'DELIVERED' ? 'COMPLETED' : 'AWAITING_RIDER');
  const eta = o.eta_seconds;
  const steps = ['AWAITING_RIDER', 'EN_ROUTE_TO_RESTAURANT', 'EN_ROUTE_TO_CUSTOMER', 'COMPLETED'];
  const idx = Math.max(0, steps.indexOf(stage));

  el.trackBody.innerHTML = `
    <div class="kv"><span class="k">Order</span><span class="oid">${short(id)}</span></div>
    <div class="kv"><span class="k">Status</span><span class="badge ${o.status}">${o.status}</span></div>
    <div class="kv"><span class="k">Total</span><span>₹${(o.total / 100).toFixed(2)}</span></div>
    <div class="kv"><span class="k">Rider</span><span>${o.rider_id ? short(o.rider_id) : '—'}</span></div>
    <div>
      <div class="eta">${eta != null ? Math.max(0, Math.round(eta)) : '—'} <small>sec ETA</small></div>
      <div class="muted" style="font-size:12px">${stage}</div>
    </div>
    <div class="timeline">
      ${steps.map((s, i) => `<div class="step ${i <= idx ? 'done' : ''}"><span class="node"></span>${s}</div>`).join('')}
    </div>
    <div class="log">${state.log.map((l) => `<div>${l}</div>`).join('')}</div>`;
}

/* ------------------------------- Boot ------------------------------- */
function toast(msg) {
  el.toast.textContent = msg;
  el.toast.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.toast.classList.remove('show'), 3200);
}

async function health() {
  try {
    const h = await api('/health');
    el.health.textContent = `ok · ${h.riders_tracked} riders tracked`;
    el.health.classList.add('ok');
  } catch {
    el.health.textContent = 'offline';
    el.health.classList.add('bad');
  }
}

el.provision.addEventListener('click', provision);
el.newOrder.addEventListener('click', newOrder);
el.fitMap.addEventListener('click', fitMap);
el.motion.addEventListener('click', () => (state.ridersLive ? stopRiders() : (startRiders(), toast('Riders are live.'))));
el.auto.addEventListener('click', () => {
  state.auto = !state.auto;
  el.auto.classList.toggle('on', state.auto);
  el.auto.textContent = state.auto ? '⏸ Auto demo' : '▶ Auto demo';
  if (state.auto) {
    toast('Auto demo on — placing an order every 4s.');
    state.autoTimer = setInterval(() => { if (state.auto && state.orders.size < 40) newOrder(); }, 4000);
  } else {
    clearInterval(state.autoTimer);
  }
});

/* ------------------------------ Startup ----------------------------- */
async function boot() {
  const cfg = await api('/api/config').catch(() => ({}));
  const key = cfg && cfg.google_maps_api_key;

  if (key && typeof google === 'undefined') {
    try {
      await loadGoogleMaps(key);
      initGoogleMap();
    } catch (e) {
      initSvgMap();
      showMapNote('Google Maps unavailable — showing canvas map.');
    }
  } else if (key) {
    initGoogleMap();
  } else {
    initSvgMap();
    showMapNote('Set GOOGLE_MAPS_API_KEY to enable Google Maps (showing canvas map).');
  }

  health();
  setInterval(health, 10000);
  render();
}

boot();
