import { navigate } from '../lib/router';
import { AccountsSection } from './AccountsSection';
import { ProvidersSection } from './ProvidersSection';
import { SyncSection } from './SyncSection';
import { McpSection } from './McpSection';
import { GeneralSection } from './GeneralSection';
import { SecuritySection } from './SecuritySection';
import styles from './Settings.module.css';

const SECTIONS = [
  { id: 'accounts', label: 'Accounts' },
  { id: 'providers', label: 'Providers' },
  { id: 'sync', label: 'Sync' },
  { id: 'mcp', label: 'MCP' },
  { id: 'security', label: 'Security' },
  { id: 'general', label: 'General' },
] as const;

export function SettingsView({ section }: { section: string }) {
  const active = SECTIONS.find((s) => s.id === section)?.id ?? 'accounts';
  return (
    <div className={styles.settings}>
      <nav className={styles.nav} aria-label="Settings sections">
        <h1 className={styles.navTitle}>Settings</h1>
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            className={`${styles.navItem} ${active === s.id ? styles.navActive : ''}`}
            aria-current={active === s.id ? 'page' : undefined}
            onClick={() => navigate(`/settings/${s.id}`)}
          >
            {s.label}
          </button>
        ))}
      </nav>
      <div className={styles.content}>
        <div className={styles.inner}>
          {active === 'accounts' && <AccountsSection />}
          {active === 'providers' && <ProvidersSection />}
          {active === 'sync' && <SyncSection />}
          {active === 'mcp' && <McpSection />}
          {active === 'security' && <SecuritySection />}
          {active === 'general' && <GeneralSection />}
        </div>
      </div>
    </div>
  );
}
