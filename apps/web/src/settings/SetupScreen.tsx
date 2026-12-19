import { useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { SetupDto } from '@emailbucket/core/api';
import { api } from '../api/client';
import { keys } from '../api/hooks';
import styles from './SetupScreen.module.css';

export function SetupScreen({ info }: { info: SetupDto }) {
  const qc = useQueryClient();
  const systemZone = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone, []);
  const zones = useMemo(() => Intl.supportedValuesOf('timeZone'), []);
  const [timezone, setTimezone] = useState(systemZone);
  const [loadDemo, setLoadDemo] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const finish = useMutation({
    mutationFn: () => api.post('/setup/complete', { timezone, loadDemo }),
    onSuccess: () => {
      qc.setQueryData<SetupDto>(keys.setup, { ...info, firstRun: false });
      void qc.invalidateQueries();
    },
    onError: (err) => setError(err.message),
  });

  return (
    <div className={styles.wrap}>
      <form
        className={styles.panel}
        onSubmit={(e) => {
          e.preventDefault();
          finish.mutate();
        }}
      >
        <div className={styles.brand}>
          <img src="/favicon.svg" alt="" width={24} height={24} />
          <span>EmailBucket</span>
        </div>
        <h1 className={styles.title}>Set up EmailBucket</h1>
        <p className={styles.text}>
          Everything runs on this machine. Your mail, tokens and settings stay in the local
          database.
        </p>

        <div className={styles.keyBox}>
          <div className="field-label">Master encryption key</div>
          <p>
            {info.masterKeyCreated ? 'A new key was generated' : 'A key is in place'} at{' '}
            <code className={styles.path}>{info.masterKeySource}</code>. It encrypts your OAuth
            secrets and refresh tokens with AES-256-GCM. Back it up: without it, stored credentials
            can't be decrypted.
          </p>
        </div>

        <label className="field">
          <span className="field-label">Timezone</span>
          <select className="select" value={timezone} onChange={(e) => setTimezone(e.target.value)}>
            {zones.map((z) => (
              <option key={z} value={z}>
                {z}
                {z === systemZone ? ' (this device)' : ''}
              </option>
            ))}
          </select>
          <span className="field-help">Used to decide what counts as “today”.</span>
        </label>

        <label className={styles.check}>
          <input
            type="checkbox"
            checked={loadDemo}
            onChange={(e) => setLoadDemo(e.target.checked)}
          />
          <span>
            Load demo data
            <span className="field-help" style={{ display: 'block' }}>
              Two sample accounts with fictional mail. You can remove them later in Settings.
            </span>
          </span>
        </label>

        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        <button className="btn btn-primary" type="submit" disabled={finish.isPending}>
          {finish.isPending && <span className="spinner" />}
          Continue
        </button>
      </form>
    </div>
  );
}
