"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getOrderRow = getOrderRow;
exports.getActiveOrdersForRider = getActiveOrdersForRider;
exports.activeOrderCount = activeOrderCount;
exports.getOfferRow = getOfferRow;
exports.listOffersForRider = listOffersForRider;
exports.pendingOfferCount = pendingOfferCount;
exports.countOffersForOrder = countOffersForOrder;
exports.getRestaurantRow = getRestaurantRow;
exports.getRiderRow = getRiderRow;
exports.getUserRow = getUserRow;
exports.getUserByEmail = getUserByEmail;
const db_1 = require("../db");
// ---- Orders ---------------------------------------------------------------
function getOrderRow(id) {
    return db_1.db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
}
function getActiveOrdersForRider(riderId, at = Date.now()) {
    return db_1.db
        .prepare(`SELECT * FROM orders WHERE rider_id = ? AND status IN ('READY','PICKED_UP') ORDER BY assigned_at ASC`)
        .all(riderId);
}
/** Orders the rider is currently committed to (assigned but not delivered). */
function activeOrderCount(riderId) {
    const row = db_1.db
        .prepare(`SELECT COUNT(*) AS n FROM orders WHERE rider_id = ? AND status IN ('READY','PICKED_UP')`)
        .get(riderId);
    return row.n;
}
// ---- Offers ---------------------------------------------------------------
function getOfferRow(id) {
    return db_1.db.prepare('SELECT * FROM offers WHERE id = ?').get(id);
}
function listOffersForRider(riderId, status = 'PENDING') {
    return db_1.db
        .prepare('SELECT * FROM offers WHERE rider_id = ? AND status = ? ORDER BY created_at ASC')
        .all(riderId, status);
}
function pendingOfferCount(riderId, at = Date.now()) {
    const row = db_1.db
        .prepare(`SELECT COUNT(*) AS n FROM offers WHERE rider_id = ? AND status = 'PENDING' AND expires_at > ?`)
        .get(riderId, at);
    return row.n;
}
function countOffersForOrder(orderId) {
    const row = db_1.db.prepare('SELECT COUNT(*) AS n FROM offers WHERE order_id = ?').get(orderId);
    return row.n;
}
// ---- Restaurants ----------------------------------------------------------
function getRestaurantRow(id) {
    return db_1.db.prepare('SELECT * FROM restaurants WHERE id = ?').get(id);
}
// ---- Riders ---------------------------------------------------------------
function getRiderRow(id) {
    return db_1.db.prepare('SELECT * FROM riders WHERE id = ?').get(id);
}
// ---- Users ----------------------------------------------------------------
function getUserRow(id) {
    return db_1.db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}
function getUserByEmail(email) {
    return db_1.db.prepare('SELECT * FROM users WHERE email = ?').get(email);
}
//# sourceMappingURL=repos.js.map