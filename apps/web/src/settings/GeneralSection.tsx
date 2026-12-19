import { useMemo } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api } from '../api/client';
import { useAccounts, useInvalidateMail, useSettings } from '../api/hooks';
import { useTheme, type ThemePreference } from '../lib/theme';
import { useToast } from '../components/Toast';
import { useUpdateSettings } from './SyncSection';
import { SectionHead } from './ui';
import styles from './Settings.module.css';

export function GeneralSection() {
  const settings = useSettings();
  const update = useUpdateSettings();
  const accounts = useAccounts();
  const [theme, setTheme] = useTheme();
  const toast = useToast();
  const invalidate = useInvalidateMail();
  const zones = useMemo(() => Intl.supportedValuesOf('timeZone'), []);
  const hasDemo = accounts.data?.some((a) => a.isDemo) ?? false;

  const demo = useMutation({
    mutationFn: (): Promise<unknown> => (hasDemo ? api.del('/demo') : api.post('/demo')),
    onSuccess: () => {
      invalidate();
      toast(hasDemo ? 'Demo accounts removed' : 'Demo accounts added');
    },
    onError: (err) => toast(err.message, 'error'),
  });

  return (
    <>
      <SectionHead title="General" />
      <div className={styles.group}>
        <div className={styles.groupBody}>
          <div className={styles.inlineFields}>
            <label className="field">
              <span className="field-label">Appearance</span>
              <select
                className="select"
                value={theme}
                onChange={(e) => setTheme(e.target.value as ThemePreference)}
              >
                <option value="system">Match system</option>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </select>
            </label>
            {settings.data && (
              <label className="field">
                <span className="field-label">Timezone</span>
                <select
                  className="select"
                  value={settings.data.timezone ?? ''}
                  onChange={(e) => update.mutate({ timezone: e.target.value || null })}
                >
                  <option value="">System default ({settings.data.effectiveTimezone})</option>
                  {zones.map((z) => (
                    <option key={z} value={z}>
                      {z}
                    </option>
                  ))}
                </select>
                <span className="field-help">Used for “today” in the MCP tools.</span>
              </label>
            )}
          </div>
        </div>
      </div>

      <div className={styles.group}>
        <div className={styles.row}>
          <div className={styles.rowMain}>
            <span className={styles.rowTitle}>Demo data</span>
            <span className={styles.rowSub}>
              {hasDemo
                ? 'Two sample accounts with fictional mail are loaded.'
                : 'Add two sample accounts with fictional mail to try the app and MCP tools.'}
            </span>
          </div>
          <button
            className={`btn ${hasDemo ? 'btn-danger' : ''}`}
            onClick={() => demo.mutate()}
            disabled={demo.isPending}
          >
            {demo.isPending && <span className="spinner" />}
            {hasDemo ? 'Remove demo data' : 'Load demo data'}
          </button>
        </div>
      </div>
    </>
  );
}
