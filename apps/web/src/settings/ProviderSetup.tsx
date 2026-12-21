import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { CredentialField } from '@emailbucket/core';
import type { ProviderDto } from '@emailbucket/core/api';
import { api } from '../api/client';
import { keys } from '../api/hooks';
import { Icon } from '../components/Icon';
import { useToast } from '../components/Toast';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { CopyField } from './ui';
import styles from './Settings.module.css';

/** Renders `**bold**` in guide text; everything else stays plain text. */
export function richText(text: string): ReactNode {
  return text
    .split('**')
    .map((part, i) =>
      i % 2 === 1 ? <strong key={i}>{part}</strong> : <Fragment key={i}>{part}</Fragment>,
    );
}

function SetupSteps({ provider }: { provider: ProviderDto }) {
  return (
    <ol className={styles.steps}>
      {provider.setupSteps.map((step, i) => (
        <li key={i} className={styles.step}>
          <span className={styles.stepNumber} aria-hidden>
            {i + 1}
          </span>
          <div className={styles.stepBody}>
            <h4 className={styles.stepTitle}>{step.title}</h4>
            <p className={styles.stepText}>{richText(step.text)}</p>
            {step.copy?.map((c) => (
              <div className="field" key={c.label}>
                <span className="field-label">{c.label}</span>
                <CopyField value={c.value} label={`${provider.displayName} ${c.label}`} />
              </div>
            ))}
            {step.link && (
              <a
                className="btn btn-sm"
                href={step.link.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                {step.link.label} <Icon name="external" size={12} />
              </a>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

function CredentialInput({
  provider,
  field,
  value,
  onChange,
}: {
  provider: ProviderDto;
  field: CredentialField;
  value: string;
  onChange: (v: string) => void;
}) {
  const id = `${provider.id}-${field.key}`;
  const stored = field.secret && provider.secretsSet.includes(field.key);
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {field.label}
        {!field.required && (
          <span className="faint" style={{ fontWeight: 400 }}>
            {' '}
            (optional)
          </span>
        )}
      </label>
      {field.type === 'select' ? (
        <select id={id} className="select" value={value} onChange={(e) => onChange(e.target.value)}>
          {field.options?.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ) : (
        <input
          id={id}
          className={`input ${field.secret || field.type === 'text' ? 'input-mono' : ''}`}
          type={field.secret ? 'password' : field.type === 'url' ? 'url' : 'text'}
          autoComplete="off"
          spellCheck={false}
          value={value}
          placeholder={
            stored ? '•••••••• (stored — leave blank to keep)' : (field.placeholder ?? '')
          }
          required={field.required && !stored}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      {field.help && <span className="field-help">{field.help}</span>}
    </div>
  );
}

/**
 * A provider's one-time setup: the numbered guide (when the provider has one)
 * followed by the form for the values it produces.
 */
export function ProviderSetup({
  provider,
  onSaved,
  onCancel,
  hideDescription,
}: {
  provider: ProviderDto;
  onSaved?: (provider: ProviderDto) => void;
  onCancel?: () => void;
  hideDescription?: boolean;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [values, setValues] = useState<Record<string, string>>({});
  const [confirmClear, setConfirmClear] = useState(false);
  const guided = provider.setupSteps.length > 0;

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
      toast(`${provider.displayName} is set up`);
      onSaved?.(data);
    },
  });
  const clear = useMutation({
    mutationFn: () => api.del(`/providers/${provider.id}/credentials`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.providers });
      toast(`${provider.displayName} credentials removed`);
    },
  });

  const set = (key: string) => (v: string) => setValues((old) => ({ ...old, [key]: v }));
  // With a guide, optional fields (e.g. a client secret not everyone needs) go under "More options".
  const main = guided
    ? provider.credentialFields.filter((f) => f.required)
    : provider.credentialFields;
  const more = guided ? provider.credentialFields.filter((f) => !f.required) : [];

  const form = (
    <form
      className={styles.setupForm}
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      {!guided && (
        <div className="field">
          <span className="field-label">Redirect URI</span>
          <CopyField value={provider.redirectUri} label={`${provider.displayName} redirect URI`} />
          <span className="field-help">
            Register this exact URI with {provider.displayName} when you create the OAuth client.
          </span>
        </div>
      )}
      {main.map((f) => (
        <CredentialInput
          key={f.key}
          provider={provider}
          field={f}
          value={values[f.key] ?? ''}
          onChange={set(f.key)}
        />
      ))}
      {more.length > 0 && (
        <details className={styles.serverSettings}>
          <summary>More options</summary>
          {more.map((f) => (
            <CredentialInput
              key={f.key}
              provider={provider}
              field={f}
              value={values[f.key] ?? ''}
              onChange={set(f.key)}
            />
          ))}
        </details>
      )}
      {save.error && (
        <p className={`${styles.inlineNote} ${styles.statusError}`} role="alert">
          {save.error.message}
        </p>
      )}
      <div className={styles.formActions}>
        <button className="btn btn-primary" type="submit" disabled={save.isPending}>
          {provider.configured ? 'Save' : `Finish ${provider.displayName} setup`}
        </button>
        {onCancel && (
          <button className="btn" type="button" onClick={onCancel}>
            Cancel
          </button>
        )}
        {!guided && provider.setupUrl && (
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
  );

  return (
    <div className={styles.setup}>
      {provider.description && !hideDescription && <p className="muted">{provider.description}</p>}
      {guided && provider.configured ? (
        <details className={styles.serverSettings}>
          <summary>Setup steps</summary>
          <SetupSteps provider={provider} />
        </details>
      ) : (
        guided && <SetupSteps provider={provider} />
      )}
      {guided && !provider.configured && (
        <h4 className={styles.stepTitle}>Paste the result here</h4>
      )}
      {form}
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
    </div>
  );
}
