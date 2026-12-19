import { eq } from 'drizzle-orm';
import { settings } from '@emailbucket/db';
import { resolveTimeZone } from '@emailbucket/core';
import type { SettingsDto } from '@emailbucket/core/api';
import type { ServiceDeps } from './deps.js';
import { UserError } from './deps.js';

export interface AppSettings {
  pollIntervalSec: number;
  initialSyncDays: number;
  timezone: string | null;
  mcpSendEnabled: boolean;
  setupCompleted: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
  pollIntervalSec: 120,
  initialSyncDays: 90,
  timezone: null,
  // Off until the user opts in from Settings → MCP.
  mcpSendEnabled: false,
  setupCompleted: false,
};

export class SettingsService {
  constructor(private readonly deps: ServiceDeps) {}

  async get(): Promise<AppSettings> {
    const rows = await this.deps.db.select().from(settings);
    const stored: Record<string, unknown> = {};
    for (const row of rows) stored[row.key] = row.value;
    return { ...DEFAULT_SETTINGS, ...(stored as Partial<AppSettings>) };
  }

  async toDto(): Promise<SettingsDto> {
    const s = await this.get();
    return { ...s, effectiveTimezone: resolveTimeZone(s.timezone) };
  }

  async update(patch: Partial<AppSettings>): Promise<AppSettings> {
    if (patch.pollIntervalSec !== undefined) {
      if (
        !Number.isInteger(patch.pollIntervalSec) ||
        patch.pollIntervalSec < 30 ||
        patch.pollIntervalSec > 86_400
      ) {
        throw new UserError('Polling interval must be between 30 seconds and 24 hours');
      }
    }
    if (patch.initialSyncDays !== undefined) {
      if (
        !Number.isInteger(patch.initialSyncDays) ||
        patch.initialSyncDays < 1 ||
        patch.initialSyncDays > 3650
      ) {
        throw new UserError('Initial sync history must be between 1 and 3650 days');
      }
    }
    if (patch.timezone) {
      if (resolveTimeZone(patch.timezone) !== patch.timezone)
        throw new UserError(`Unknown timezone "${patch.timezone}"`);
    }
    for (const [key, value] of Object.entries(patch)) {
      if (!(key in DEFAULT_SETTINGS) || value === undefined) continue;
      await this.deps.db
        .insert(settings)
        .values({ key, value })
        .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
    }
    return this.get();
  }

  async reset(key: keyof AppSettings): Promise<void> {
    await this.deps.db.delete(settings).where(eq(settings.key, key));
  }
}
