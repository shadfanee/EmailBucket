import type { Logger, ProviderRegistry } from '@emailbucket/core';
import type { Database } from '@emailbucket/db';

export interface ServiceDeps {
  db: Database;
  registry: ProviderRegistry;
  masterKey: Buffer;
  logger: Logger;
  /** Base URL used to build OAuth redirect URIs, e.g. http://localhost:8080 */
  publicUrl: string;
  fetch?: typeof fetch;
  /** DNS MX lookup, replaceable in tests. */
  resolveMx?: (domain: string) => Promise<{ exchange: string; priority: number }[]>;
}

export const silentLogger: Logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};

/** Thrown for problems the user can fix (shown as-is in the UI and MCP). */
export class UserError extends Error {
  constructor(
    message: string,
    readonly code = 'bad_request',
    readonly status = 400,
  ) {
    super(message);
    this.name = 'UserError';
  }
}

/** Returns the first row of a query that must return one (e.g. INSERT … RETURNING). */
export function first<T>(rows: T[]): T {
  const row = rows[0];
  if (row === undefined) throw new Error('Expected a row but the query returned none');
  return row;
}
