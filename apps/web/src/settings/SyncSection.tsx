import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { SettingsDto } from '@emailbucket/core/api';
import { api } from '../api/client';
import { keys, useSettings } from '../api/hooks';
import { useToast } from '../components/Toast';
import { SectionHead } from './ui';
import styles from './Settings.module.css';

const INTERVALS = [
  [60, 'Every minute'],
  [120, 'Every 2 minutes'],
  [300, 'Every 5 minutes'],
  [600, 'Every 10 minutes'],
  [900, 'Every 15 minutes'],
  [1800, 'Every 30 minutes'],
  [3600, 'Every hour'],
] as const;

const HISTORY = [
  [7, 'Last 7 days'],
  [30, 'Last 30 days'],
  [90, 'Last 90 days'],
  [180, 'Last 6 months'],
  [365, 'Last year'],
  [1825, 'Last 5 years'],
] as const;

export function useUpdateSettings() {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (patch: Partial<SettingsDto>) => api.put<SettingsDto>('/settings', patch),
    onSuccess: (data) => {
      qc.setQueryData(keys.settings, data);
      void qc.invalidateQueries({ queryKey: keys.mcpInfo });
      toast('Settings saved');
    },
    onError: (err) => toast(err.message, 'error'),
  });
}

export function SyncSection() {
  const settings = useSettings();
  const update = useUpdateSettings();
  const s = settings.data;

  return (
    <>
      <SectionHead
        title="Sync"
        description="How often EmailBucket checks for new mail, and how far back the first sync goes."
      />
      {s && (
        <div className={styles.group}>
          <div className={styles.groupBody}>
            <div className={styles.inlineFields}>
              <label className="field">
                <span className="field-label">Check for new mail</span>
                <select
                  className="select"
                  value={s.pollIntervalSec}
                  onChange={(e) => update.mutate({ pollIntervalSec: Number(e.target.value) })}
                >
                  {!INTERVALS.some(([v]) => v === s.pollIntervalSec) && (
                    <option value={s.pollIntervalSec}>Every {s.pollIntervalSec} s</option>
                  )}
                  {INTERVALS.map(([v, label]) => (
                    <option key={v} value={v}>
                      {label}
                    </option>
                  ))}
                </select>
                <span className="field-help">Each account is polled on its own schedule.</span>
              </label>
              <label className="field">
                <span className="field-label">History on first sync</span>
                <select
                  className="select"
                  value={s.initialSyncDays}
                  onChange={(e) => update.mutate({ initialSyncDays: Number(e.target.value) })}
                >
                  {!HISTORY.some(([v]) => v === s.initialSyncDays) && (
                    <option value={s.initialSyncDays}>Last {s.initialSyncDays} days</option>
                  )}
                  {HISTORY.map(([v, label]) => (
                    <option key={v} value={v}>
                      {label}
                    </option>
                  ))}
                </select>
                <span className="field-help">Applies to accounts added from now on.</span>
              </label>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
