import type { ServiceDeps } from './deps.js';
import { SettingsService } from './settings.js';
import { ProviderConfigService } from './providers.js';
import { AccountService } from './accounts.js';
import { MessageService } from './messages.js';
import { SyncEngine } from './sync.js';
import { AuditService } from './audit.js';
import { SendService } from './send.js';
import { McpTokenService } from './mcp-tokens.js';
import { AuthService } from './auth.js';
import { DiscoveryService } from './discovery.js';

export * from './deps.js';
export * from './settings.js';
export * from './providers.js';
export * from './accounts.js';
export * from './messages.js';
export * from './sync.js';
export * from './audit.js';
export * from './send.js';
export * from './mcp-tokens.js';
export * from './auth.js';
export * from './discovery.js';

export interface Services {
  deps: ServiceDeps;
  settings: SettingsService;
  providers: ProviderConfigService;
  accounts: AccountService;
  messages: MessageService;
  sync: SyncEngine;
  audit: AuditService;
  send: SendService;
  mcpTokens: McpTokenService;
  auth: AuthService;
  discovery: DiscoveryService;
}

export function createServices(deps: ServiceDeps): Services {
  const settings = new SettingsService(deps);
  const providers = new ProviderConfigService(deps);
  const accounts = new AccountService(deps, providers);
  const messages = new MessageService(deps, accounts);
  const audit = new AuditService(deps);
  return {
    deps,
    settings,
    providers,
    accounts,
    messages,
    sync: new SyncEngine(deps, accounts, messages, settings),
    audit,
    send: new SendService(deps, accounts, messages, audit),
    mcpTokens: new McpTokenService(deps),
    auth: new AuthService(deps, { publicUrl: deps.publicUrl }),
    discovery: new DiscoveryService(deps),
  };
}
