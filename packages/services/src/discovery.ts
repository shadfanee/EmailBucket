import { resolveMx as dnsResolveMx } from 'node:dns/promises';
import { isValidEmail, type EmailProvider } from '@emailbucket/core';
import type { DiscoveryDto } from '@emailbucket/core/api';
import type { ServiceDeps } from './deps.js';
import { UserError } from './deps.js';

/** The whole lookup gives up after this long and uses what it has. */
const DISCOVERY_MS = 8000;
const MX_MS = 4000;

type MxResult = { hosts: string[]; receivesMail: boolean | null };

/**
 * Works out how to add an email address: a provider with its own sign-in
 * (Gmail, Outlook, including custom domains hosted there), or IMAP with the
 * server settings filled in.
 */
export class DiscoveryService {
  constructor(private readonly deps: ServiceDeps) {}

  async discover(rawEmail: string): Promise<DiscoveryDto> {
    const email = rawEmail.trim();
    const at = email.lastIndexOf('@');
    const domain = email.slice(at + 1).toLowerCase();
    if (!isValidEmail(email) || at < 1 || !/^([a-z0-9-]+\.)+[a-z0-9-]{2,}$/.test(domain))
      throw new UserError('Enter a full email address, like name@example.com');
    const address = `${email.slice(0, at)}@${domain}`;

    const mx = await this.mx(domain);
    const visible = this.deps.registry.list().filter((p) => !p.hidden);
    const matched = this.match(visible, domain, mx.hosts);
    const passwordProvider = visible.find((p) => p.discoverSettings && p.accountFields?.length);
    const passwordFallback = !matched || matched.provider.detect?.imapPasswords !== false;

    let password: DiscoveryDto['password'] = null;
    if (passwordProvider?.discoverSettings && passwordFallback) {
      try {
        const found = await passwordProvider.discoverSettings(
          {
            fetch: this.deps.fetch ?? fetch,
            logger: this.deps.logger,
            signal: AbortSignal.timeout(DISCOVERY_MS),
          },
          address,
          { mx: mx.hosts },
        );
        password = {
          providerId: passwordProvider.id,
          values: found.values,
          source: found.source,
          summary: found.summary,
          oauthOnly: found.oauthOnly ?? false,
          passwordHelp: found.passwordHelp ?? null,
        };
      } catch (err) {
        this.deps.logger.warn({ domain, err: String(err) }, 'server settings lookup failed');
      }
    }

    return {
      email: address,
      domain,
      receivesMail: mx.receivesMail,
      match: matched
        ? { providerId: matched.provider.id, via: matched.via, passwordFallback }
        : null,
      password,
    };
  }

  private match(
    providers: EmailProvider[],
    domain: string,
    mx: string[],
  ): { provider: EmailProvider; via: 'domain' | 'mx' } | null {
    for (const provider of providers) {
      if (provider.detect?.domains?.some((re) => re.test(domain)))
        return { provider, via: 'domain' };
    }
    // The primary exchanger decides; backup MX hosts are often a filtering service.
    const primary = mx[0];
    if (!primary) return null;
    for (const provider of providers) {
      if (provider.detect?.mx?.some((re) => re.test(primary))) return { provider, via: 'mx' };
    }
    return null;
  }

  /** The domain's mail exchangers, best first. */
  private async mx(domain: string): Promise<MxResult> {
    const resolve = this.deps.resolveMx ?? dnsResolveMx;
    let timer: NodeJS.Timeout | undefined;
    try {
      const records = await Promise.race([
        resolve(domain),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(Object.assign(new Error('timeout'), { code: 'ETIMEOUT' })),
            MX_MS,
          );
        }),
      ]);
      const hosts = [...records]
        .sort((a, b) => a.priority - b.priority)
        .map((r) => r.exchange.toLowerCase().replace(/\.$/, ''))
        .filter((h) => h && h !== '.');
      // A "null MX" (RFC 7505) says the domain takes no mail.
      return { hosts, receivesMail: hosts.length > 0 };
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'ENOTFOUND' || code === 'ENODATA') return { hosts: [], receivesMail: false };
      return { hosts: [], receivesMail: null };
    } finally {
      clearTimeout(timer);
    }
  }
}
