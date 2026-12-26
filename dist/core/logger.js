"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.logger = void 0;
const config_1 = require("../config");
const order = { debug: 10, info: 20, warn: 30, error: 40 };
function enabled(level) {
    const min = order[config_1.config.logLevel in order ? config_1.config.logLevel : 'info'];
    return order[level] >= min;
}
function emit(level, msg, meta) {
    if (!enabled(level))
        return;
    const line = `[${new Date().toISOString()}] ${level.toUpperCase()} ${msg}`;
    const args = meta === undefined ? [line] : [line, meta];
    if (level === 'error')
        console.error(...args);
    else if (level === 'warn')
        console.warn(...args);
    else
        console.log(...args);
}
exports.logger = {
    debug: (msg, meta) => emit('debug', msg, meta),
    info: (msg, meta) => emit('info', msg, meta),
    warn: (msg, meta) => emit('warn', msg, meta),
    error: (msg, meta) => emit('error', msg, meta),
};
//# sourceMappingURL=logger.js.map