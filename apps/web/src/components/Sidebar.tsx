import type { AccountDto, CountsDto, Folder } from '@emailbucket/core/api';
import { Icon, type IconName } from './Icon';
import { mailPath, navigate, type Route } from '../lib/router';
import { FOLDER_LABELS } from '../lib/format';
import type { ThemePreference } from '../lib/theme';
import styles from './Sidebar.module.css';

const FOLDERS: { id: Folder; icon: IconName }[] = [
  { id: 'inbox', icon: 'inbox' },
  { id: 'sent', icon: 'send' },
  { id: 'archive', icon: 'archive' },
  { id: 'trash', icon: 'trash' },
];

const THEME_NEXT: Record<ThemePreference, ThemePreference> = {
  system: 'light',
  light: 'dark',
  dark: 'system',
};
const THEME_ICON: Record<ThemePreference, IconName> = {
  system: 'monitor',
  light: 'sun',
  dark: 'moon',
};

interface Props {
  route: Route;
  accounts: AccountDto[];
  counts: CountsDto | undefined;
  onCompose: () => void;
  theme: ThemePreference;
  onTheme: (t: ThemePreference) => void;
  onShortcuts: () => void;
  onSignOut: () => void;
}

function Count({ value }: { value: number }) {
  return value > 0 ? <span className={styles.count}>{value > 999 ? '999+' : value}</span> : null;
}

function StatusMark({ account }: { account: AccountDto }) {
  if (account.syncPaused) return <span className={styles.statusText}>Paused</span>;
  if (account.status === 'needs_reauth' || account.status === 'error') {
    return (
      <span
        className={account.status === 'needs_reauth' ? styles.warn : styles.error}
        title={account.statusMessage ?? undefined}
        aria-label={account.status === 'needs_reauth' ? 'Needs re-authentication' : 'Sync error'}
      >
        <Icon name="alert" size={14} />
      </span>
    );
  }
  if (account.status === 'syncing')
    return <span className={`spinner ${styles.sync}`} aria-label="Syncing" />;
  return null;
}

export function Sidebar({
  route,
  accounts,
  counts,
  onCompose,
  theme,
  onTheme,
  onShortcuts,
  onSignOut,
}: Props) {
  const scope = route.view === 'mail' ? route.scope : null;
  const folder = route.view === 'mail' ? route.folder : null;
  const folderCounts = scope && scope !== 'all' ? counts?.accounts[scope] : counts?.all;

  return (
    <nav className={styles.sidebar} aria-label="Mailboxes">
      <div className={styles.top}>
        <div className={styles.brand}>
          <img src="/favicon.svg" alt="" width={18} height={18} />
          <span>EmailBucket</span>
        </div>
        <button
          className={`btn btn-primary ${styles.compose}`}
          onClick={onCompose}
          disabled={!accounts.length}
        >
          <Icon name="compose" size={15} />
          Compose
          <span className={styles.composeKey}>C</span>
        </button>
      </div>

      <div className={styles.scroll}>
        <ul className={styles.list}>
          <li>
            <button
              className={`${styles.item} ${scope === 'all' ? styles.active : ''}`}
              aria-current={scope === 'all' ? 'page' : undefined}
              onClick={() => navigate(mailPath('all', folder ?? 'inbox'))}
            >
              <Icon name="layers" />
              <span className={styles.label}>All mail</span>
              <Count value={counts?.all.inbox.unread ?? 0} />
            </button>
          </li>
        </ul>

        {accounts.length > 0 && (
          <>
            <h2 className={styles.heading}>Accounts</h2>
            <ul className={styles.list}>
              {accounts.map((a) => (
                <li key={a.id}>
                  <button
                    className={`${styles.item} ${scope === a.id ? styles.active : ''}`}
                    aria-current={scope === a.id ? 'page' : undefined}
                    onClick={() => navigate(mailPath(a.id, folder ?? 'inbox'))}
                    title={a.email}
                  >
                    <span className={styles.dotWrap}>
                      <span className="dot" style={{ background: a.color }} />
                    </span>
                    <span className={styles.label}>{a.displayName}</span>
                    <StatusMark account={a} />
                    <Count value={counts?.accounts[a.id]?.inbox.unread ?? 0} />
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}

        {scope && accounts.length > 0 && (
          <>
            <h2 className={styles.heading}>Folders</h2>
            <ul className={styles.list}>
              {FOLDERS.map((f) => (
                <li key={f.id}>
                  <button
                    className={`${styles.item} ${folder === f.id ? styles.active : ''}`}
                    aria-current={folder === f.id ? 'page' : undefined}
                    onClick={() => navigate(mailPath(scope, f.id))}
                  >
                    <Icon name={f.icon} />
                    <span className={styles.label}>{FOLDER_LABELS[f.id]}</span>
                    {f.id === 'inbox' && <Count value={folderCounts?.inbox.unread ?? 0} />}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      <div className={styles.bottom}>
        <button
          className={`${styles.item} ${route.view === 'settings' ? styles.active : ''}`}
          onClick={() => navigate('/settings/accounts')}
          aria-current={route.view === 'settings' ? 'page' : undefined}
        >
          <Icon name="settings" />
          <span className={styles.label}>Settings</span>
        </button>
        <div className={styles.tools}>
          <button
            className="btn btn-ghost btn-icon btn-sm"
            onClick={() => onTheme(THEME_NEXT[theme])}
            title={`Theme: ${theme} (click to change)`}
            aria-label={`Theme: ${theme}. Change theme`}
          >
            <Icon name={THEME_ICON[theme]} />
          </button>
          <button
            className="btn btn-ghost btn-icon btn-sm"
            onClick={onShortcuts}
            title="Keyboard shortcuts (?)"
            aria-label="Keyboard shortcuts"
          >
            <Icon name="keyboard" />
          </button>
          <button
            className="btn btn-ghost btn-icon btn-sm"
            onClick={onSignOut}
            title="Sign out"
            aria-label="Sign out"
          >
            <Icon name="logout" />
          </button>
        </div>
      </div>
    </nav>
  );
}
