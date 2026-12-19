import { navigate } from '../lib/router';
import styles from './EmptyState.module.css';

export function NoAccounts({
  onLoadDemo,
  loadingDemo,
}: {
  onLoadDemo: () => void;
  loadingDemo: boolean;
}) {
  return (
    <div className={styles.wrap}>
      <div className={styles.box}>
        <h1 className={styles.title}>No accounts yet</h1>
        <p className={styles.text}>
          Connect a Gmail or Outlook account to start. Each account keeps its own inbox, and All
          mail shows them together.
        </p>
        <div className={styles.actions}>
          <button className="btn btn-primary" onClick={() => navigate('/settings/accounts')}>
            Add account
          </button>
          <button className="btn" onClick={onLoadDemo} disabled={loadingDemo}>
            {loadingDemo && <span className="spinner" />}
            Load demo data
          </button>
        </div>
        <p className={styles.note}>
          Adding an account needs OAuth credentials from Google or Microsoft first. See Settings →
          Providers.
        </p>
      </div>
    </div>
  );
}
