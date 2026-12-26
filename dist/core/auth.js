"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.signToken = signToken;
exports.verifyToken = verifyToken;
exports.authenticate = authenticate;
exports.requireRole = requireRole;
exports.requireSelfOrAdmin = requireSelfOrAdmin;
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const config_1 = require("../config");
const errors_1 = require("./errors");
const logger_1 = require("./logger");
function signToken(user) {
    return jsonwebtoken_1.default.sign({ sub: user.id, role: user.role, name: user.name ?? '' }, config_1.config.jwtSecret, {
        expiresIn: '30d',
    });
}
function verifyToken(token) {
    try {
        const payload = jsonwebtoken_1.default.verify(token, config_1.config.jwtSecret);
        return { id: String(payload.sub), role: payload.role, name: payload.name };
    }
    catch (e) {
        logger_1.logger.debug('JWT verification failed', e instanceof Error ? e.message : e);
        throw errors_1.AppError.unauthorized('Invalid or expired token');
    }
}
/** Requires a valid Bearer token. */
function authenticate(req, _res, next) {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
        return next(errors_1.AppError.unauthorized());
    }
    try {
        req.user = verifyToken(header.slice('Bearer '.length).trim());
        next();
    }
    catch (e) {
        next(e);
    }
}
/** Requires the authenticated user to have one of the given roles. */
function requireRole(...roles) {
    return (req, _res, next) => {
        if (!req.user)
            return next(errors_1.AppError.unauthorized());
        if (!roles.includes(req.user.role)) {
            return next(errors_1.AppError.forbidden(`Requires role: ${roles.join(' or ')}`));
        }
        next();
    };
}
/**
 * Allows the action when the caller is an admin, or is the same actor as the
 * `:id` path param. Used for "act on your own resources" rules.
 */
function requireSelfOrAdmin(paramName = 'id') {
    return (req, _res, next) => {
        if (!req.user)
            return next(errors_1.AppError.unauthorized());
        if (req.user.role === 'admin')
            return next();
        if (req.user.id !== req.params[paramName]) {
            return next(errors_1.AppError.forbidden('You may only act on your own resources'));
        }
        next();
    };
}
//# sourceMappingURL=auth.js.map