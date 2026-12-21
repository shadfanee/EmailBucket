import { eq } from 'drizzle-orm';
import { providerConfigs } from '@emailbucket/db';
import {
  decryptJson,
  encryptJson,
  ProviderNotConfiguredError,
  type EmailProvider,
  type ProviderContext,
} from '@emailbucket/core';
import type { ProviderDto } from '@emailbucket/core/api';
import type { ServiceDeps } from './deps.js';
import { UserError } from './deps.js';

export class ProviderConfigService {
  constructor(private readonly deps: ServiceDeps) {}

  redirectUri(providerId: string): string {
    return `${this.deps.publicUrl}/api/oauth/callback/${providerId}`;
  }

  private async load(providerId: string) {
    const [row] = await this.deps.db
      .select()
      .from(providerConfigs)
      .where(eq(providerConfigs.providerId, providerId));
    const secrets = row?.secretsEnc
      ? decryptJson<Record<string, string>>(row.secretsEnc, this.deps.masterKey)
      : {};
    return { config: row?.config ?? {}, secrets };
  }

  private isComplete(provider: EmailProvider, values: Record<string, string>): boolean {
    return provider.credentialFields.every((f) => !f.required || Boolean(values[f.key]?.trim()));
  }

  /** Builds the runtime context for a provider. Throws if required credentials are missing. */
  async getContext(provider: EmailProvider): Promise<ProviderContext> {
    const { config, secrets } = await this.load(provider.id);
    const credentials: Record<string, string> = {};
    for (const field of provider.credentialFields) {
      const value =
        (field.secret ? secrets[field.key] : config[field.key]) ?? field.defaultValue ?? '';
      credentials[field.key] = value;
    }
    if (!this.isComplete(provider, credentials))
      throw new ProviderNotConfiguredError(provider.displayName);
    return {
      credentials,
      redirectUri: this.redirectUri(provider.id),
      fetch: this.deps.fetch ?? fetch,
      logger: this.deps.logger,
    };
  }

  async describe(provider: EmailProvider): Promise<ProviderDto> {
    const { config, secrets } = await this.load(provider.id);
    const values: Record<string, string> = {};
    const secretsSet: string[] = [];
    const merged: Record<string, string> = {};
    for (const field of provider.credentialFields) {
      if (field.secret) {
        if (secrets[field.key]) secretsSet.push(field.key);
        merged[field.key] = secrets[field.key] ?? '';
      } else {
        values[field.key] = config[field.key] ?? field.defaultValue ?? '';
        merged[field.key] = values[field.key] ?? '';
      }
    }
    return {
      id: provider.id,
      displayName: provider.displayName,
      icon: provider.icon,
      authType: provider.authType,
      description: provider.description ?? null,
      setupUrl: provider.setupUrl ?? null,
      hidden: provider.hidden ?? false,
      credentialFields: provider.credentialFields,
      accountFields: provider.accountFields ?? [],
      setupSteps: (provider.setupSteps ?? []).map((step) => ({
        ...step,
        ...(step.copy
          ? {
              copy: step.copy.map((c) => ({
                ...c,
                value: c.value.replaceAll('{redirectUri}', this.redirectUri(provider.id)),
              })),
            }
          : {}),
      })),
      signInNote: provider.signInNote ?? null,
      configured: provider.credentialFields.length === 0 || this.isComplete(provider, merged),
      values,
      secretsSet,
      redirectUri: this.redirectUri(provider.id),
    };
  }

  async listDescribed(): Promise<ProviderDto[]> {
    return Promise.all(this.deps.registry.list().map((p) => this.describe(p)));
  }

  /**
   * Saves credentials. Empty secret values keep the stored secret, so the UI
   * never needs to see a secret to save the rest of the form.
   */
  async save(providerId: string, input: Record<string, string>): Promise<ProviderDto> {
    const provider = this.deps.registry.get(providerId);
    const current = await this.load(providerId);
    const config: Record<string, string> = {};
    const secrets: Record<string, string> = { ...current.secrets };
    for (const field of provider.credentialFields) {
      const raw = input[field.key];
      const value = typeof raw === 'string' ? raw.trim() : '';
      if (field.secret) {
        if (value) secrets[field.key] = value;
      } else {
        if (field.type === 'select' && value && !field.options?.some((o) => o.value === value)) {
          throw new UserError(`Invalid value for ${field.label}`);
        }
        config[field.key] = value || field.defaultValue || '';
      }
      const effective = field.secret ? secrets[field.key] : config[field.key];
      if (field.required && !effective) throw new UserError(`${field.label} is required`);
    }
    const secretsEnc = Object.keys(secrets).length
      ? encryptJson(secrets, this.deps.masterKey)
      : null;
    await this.deps.db
      .insert(providerConfigs)
      .values({ providerId, config, secretsEnc })
      .onConflictDoUpdate({
        target: providerConfigs.providerId,
        set: { config, secretsEnc, updatedAt: new Date() },
      });
    return this.describe(provider);
  }

  async clear(providerId: string): Promise<void> {
    await this.deps.db.delete(providerConfigs).where(eq(providerConfigs.providerId, providerId));
  }
}
