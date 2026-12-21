import { ProviderRegistry } from '@emailbucket/core';
import { demoProvider } from '@emailbucket/provider-demo';
import { gmailProvider } from '@emailbucket/provider-gmail';
import { imapProvider } from '@emailbucket/provider-imap';
import { outlookProvider } from '@emailbucket/provider-outlook';

/**
 * The one place providers are registered. To add a provider: create a package
 * that implements `EmailProvider`, add it as a dependency here and register it.
 * The UI, API and MCP server pick it up automatically.
 */
export function createProviderRegistry(): ProviderRegistry {
  return new ProviderRegistry()
    .register(gmailProvider)
    .register(outlookProvider)
    .register(imapProvider)
    .register(demoProvider);
}
