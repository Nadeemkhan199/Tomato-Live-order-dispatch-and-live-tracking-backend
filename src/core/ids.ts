import { randomUUID } from 'crypto';

/** Create a prefixed, sortable-enough unique id, e.g. ord_3f1c... */
export function newId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '')}`;
}

export function now(): number {
  return Date.now();
}

export function toEpochSeconds(ms: number): number {
  return Math.floor(ms / 1000);
}
