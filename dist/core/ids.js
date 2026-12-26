"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.newId = newId;
exports.now = now;
exports.toEpochSeconds = toEpochSeconds;
const crypto_1 = require("crypto");
/** Create a prefixed, sortable-enough unique id, e.g. ord_3f1c... */
function newId(prefix) {
    return `${prefix}_${(0, crypto_1.randomUUID)().replace(/-/g, '')}`;
}
function now() {
    return Date.now();
}
function toEpochSeconds(ms) {
    return Math.floor(ms / 1000);
}
//# sourceMappingURL=ids.js.map