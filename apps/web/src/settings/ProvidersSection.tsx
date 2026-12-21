import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ProviderDto } from '@emailbucket/core/api';
import { api } from '../api/client';
import { keys, useProviders } from '../api/hooks';
import { Icon, ProviderIcon } from '../components/Icon';
import { useToast } from '../components/Toast';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { CopyField, SectionHead } from './ui';
import styles from './Settings.module.css';

/** A setup form generated entirely from the provider's `credentialFields`. */
function ProviderForm({ provider }: { provider: ProviderDto }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [values, setValues] = useState<Record<string, string>>({});
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    const initial: Record<string, string> = {};
    for (const f of provider.credentialFields)
      initial[f.key] = f.secret ? '' : (provider.values[f.key] ?? '');
    setValues(initial);
  }, [provider]);

  const save = useMutation({
    mutationFn: () => api.put<ProviderDto>(`/providers/${provider.id}/credentials`, values),
    onSuccess: (data) => {
      qc.setQueryData<ProviderDto[]>(keys.providers, (old) =>
        old?.map((p) => (p.id === data.id ? data : p)),
      );
      toast(`${provider.displayName} credentials saved`);
    },
    onError: (err) => toast(err.message, 'error'),
  });
  const clear = useMutation({
    mutationFn: () => api.del(`/providers/${provider.id}/credentials`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.providers });
      toast(`${provider.displayName} credentials removed`);
    },
  });

  return (
    <section className={styles.group} aria-labelledby={`prov-${provider.id}`}>
      <header className={styles.groupHead}>
        <ProviderIcon svg={provider.icon} size={18} />
        <h3 id={`prov-${provider.id}`} className={styles.groupTitle}>
          {provider.displayName}
        </h3>
        {provider.configured ? (
          <span className="badge badge-ok">
            <Icon name="check" size={12} /> Configured
          </span>
        ) : (
          <span className="badge">Not configured</span>
        )}
      </header>
      <form
        className={styles.groupBody}
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        {provider.description && <p className="muted">{provider.description}</p>}

        <div className="field">
          <span className="field-label">Redirect URI</span>
          <CopyField value={provider.redirectUri} label={`${provider.displayName} redirect URI`} />
          <span className="field-help">
            Register this exact URI with {provider.displayName} when you create the OAuth client.
          </span>
        </div>

        {provider.credentialFields.map((f) => {
          const id = `${provider.id}-${f.key}`;
          const stored = f.secret && provider.secretsSet.includes(f.key);
          return (
            <div className="field" key={f.key}>
              <label className="field-label" htmlFor={id}>
                {f.label}
                {!f.required && (
                  <span className="faint" style={{ fontWeight: 400 }}>
                    {' '}
                    (optional)
                  </span>
                )}
              </label>
              {f.type === 'select' ? (
                <select
                  id={id}
                  className="select"
                  value={values[f.key] ?? ''}
                  onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                >
                  {f.options?.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id={id}
                  className={`input ${f.secret || f.type === 'text' ? 'input-mono' : ''}`}
                  type={f.secret ? 'password' : f.type === 'url' ? 'url' : 'text'}
                  autoComplete="off"
                  spellCheck={false}
                  value={values[f.key] ?? ''}
                  placeholder={
                    stored ? '•••••••• (stored — leave blank to keep)' : (f.placeholder ?? '')
                  }
                  required={f.required && !stored}
                  onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                />
              )}
              {f.help && <span className="field-help">{f.help}</span>}
            </div>
          );
        })}

        <div className={styles.formActions}>
          <button className="btn btn-primary" type="submit" disabled={save.isPending}>
            Save credentials
          </button>
          {provider.setupUrl && (
            <a
              className="btn btn-ghost"
              href={provider.setupUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open developer console <Icon name="external" size={13} />
            </a>
          )}
          <span style={{ flex: 1 }} />
          {provider.configured && (
            <button
              className="btn btn-ghost btn-danger"
              type="button"
              onClick={() => setConfirmClear(true)}
            >
              Remove credentials
            </button>
          )}
        </div>
      </form>
      <ConfirmDialog
        open={confirmClear}
        title={`Remove ${provider.displayName} credentials?`}
        message="Connected accounts for this provider will stop syncing until credentials are added again."
        confirmLabel="Remove"
        danger
        onConfirm={() => {
          setConfirmClear(false);
          clear.mutate();
        }}
        onCancel={() => setConfirmClear(false)}
      />
    </section>
  );
}

export function ProvidersSection() {
  const providers = useProviders();
  const visible = (providers.data ?? []).filter((p) => !p.hidden && p.credentialFields.length > 0);
  return (
    <>
      <SectionHead
        title="Providers"
        description="Paste the OAuth client credentials you created with each provider. Secrets are encrypted on this machine and never shown again."
      />
      {visible.map((p) => (
        <ProviderForm key={p.id} provider={p} />
      ))}
      {providers.isSuccess && visible.length === 0 && (
        <p className="muted">No providers are registered.</p>
      )}
    </>
  );
}
