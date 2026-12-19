import type { EmailProvider } from './provider.js';

const ID_PATTERN = /^[a-z][a-z0-9-]{1,31}$/;

export class ProviderRegistry {
  private readonly providers = new Map<string, EmailProvider>();

  register(provider: EmailProvider): this {
    if (!ID_PATTERN.test(provider.id)) {
      throw new Error(
        `Invalid provider id "${provider.id}": use lowercase letters, digits and dashes`,
      );
    }
    if (this.providers.has(provider.id)) {
      throw new Error(`Provider "${provider.id}" is already registered`);
    }
    const keys = new Set<string>();
    for (const field of provider.credentialFields) {
      if (keys.has(field.key)) {
        throw new Error(`Provider "${provider.id}" declares credential field "${field.key}" twice`);
      }
      keys.add(field.key);
    }
    this.providers.set(provider.id, provider);
    return this;
  }

  get(id: string): EmailProvider {
    const provider = this.providers.get(id);
    if (!provider) throw new Error(`Unknown provider "${id}"`);
    return provider;
  }

  has(id: string): boolean {
    return this.providers.has(id);
  }

  list(): EmailProvider[] {
    return [...this.providers.values()];
  }
}
