import crypto from 'crypto';
import { db, UserRow } from '../db';
import { AppError } from '../core/errors';
import { newId, now } from '../core/ids';
import { Role } from '../core/auth';
import { getUserByEmail } from './repos';

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string | null): boolean {
  if (!stored) return false;
  const [salt, hash] = stored.split(':');
  if (!salt || !hash) return false;
  const calc = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return calc.length === expected.length && crypto.timingSafeEqual(calc, expected);
}

export interface CreateUserInput {
  role: Role;
  name?: string;
  email?: string;
  password?: string;
  id?: string;
}

export function createUser(input: CreateUserInput): UserRow {
  if (input.email) {
    const existing = getUserByEmail(input.email);
    if (existing) throw AppError.conflict('email_taken', 'That email is already registered');
  }
  const id = input.id ?? newId('usr');
  const ts = now();
  db.prepare(
    `INSERT INTO users (id, role, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, input.role, input.name ?? null, input.email ?? null, input.password ? hashPassword(input.password) : null, ts);
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow;
}

export function serializeUser(row: UserRow) {
  return { id: row.id, role: row.role, name: row.name, email: row.email, created_at: new Date(row.created_at).toISOString() };
}
