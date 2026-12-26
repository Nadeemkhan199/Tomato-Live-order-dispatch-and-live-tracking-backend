"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.hashPassword = hashPassword;
exports.verifyPassword = verifyPassword;
exports.createUser = createUser;
exports.serializeUser = serializeUser;
const crypto_1 = __importDefault(require("crypto"));
const db_1 = require("../db");
const errors_1 = require("../core/errors");
const ids_1 = require("../core/ids");
const repos_1 = require("./repos");
function hashPassword(password) {
    const salt = crypto_1.default.randomBytes(16).toString('hex');
    const hash = crypto_1.default.scryptSync(password, salt, 64).toString('hex');
    return `${salt}:${hash}`;
}
function verifyPassword(password, stored) {
    if (!stored)
        return false;
    const [salt, hash] = stored.split(':');
    if (!salt || !hash)
        return false;
    const calc = crypto_1.default.scryptSync(password, salt, 64);
    const expected = Buffer.from(hash, 'hex');
    return calc.length === expected.length && crypto_1.default.timingSafeEqual(calc, expected);
}
function createUser(input) {
    if (input.email) {
        const existing = (0, repos_1.getUserByEmail)(input.email);
        if (existing)
            throw errors_1.AppError.conflict('email_taken', 'That email is already registered');
    }
    const id = input.id ?? (0, ids_1.newId)('usr');
    const ts = (0, ids_1.now)();
    db_1.db.prepare(`INSERT INTO users (id, role, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)`).run(id, input.role, input.name ?? null, input.email ?? null, input.password ? hashPassword(input.password) : null, ts);
    return db_1.db.prepare('SELECT * FROM users WHERE id = ?').get(id);
}
function serializeUser(row) {
    return { id: row.id, role: row.role, name: row.name, email: row.email, created_at: new Date(row.created_at).toISOString() };
}
//# sourceMappingURL=users.js.map