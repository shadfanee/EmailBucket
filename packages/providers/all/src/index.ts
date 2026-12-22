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
export function createProviderRegistry(
  options: { gmailApi?: boolean } = { gmailApi: process.env.EMAILBUCKET_GMAIL_API === 'on' },
): ProviderRegistry {
  return (
    new ProviderRegistry()
      // Gmail signs in with an app password over IMAP by default. The Gmail API provider
      // needs a Google Cloud project; it stays registered (so accounts added with it keep
      // working) but is only offered when EMAILBUCKET_GMAIL_API=on.
      .register(options.gmailApi ? gmailProvider : { ...gmailProvider, hidden: true })
      .register(outlookProvider)
      .register(imapProvider)
      .register(demoProvider)
  );
}
