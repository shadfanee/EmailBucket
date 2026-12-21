import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { CredentialField } from '@emailbucket/core';
import type { AccountDto, ProviderDto } from '@emailbucket/core/api';
import { api } from '../api/client';
import { keys } from '../api/hooks';
import { useToast } from '../components/Toast';
import styles from './Settings.module.css';

interface Props {
  provider: ProviderDto;
  /** Set to change the password or server settings of an existing account. */
  account?: AccountDto;
  /** Values to start with, e.g. detected server settings. */
  initial?: Record<string, string>;
  /** Show the server settings unfolded, e.g. when they were only guessed. */
  openServerSettings?: boolean;
  /** The field that gets the cursor first. */
  autoFocusKey?: string;
  onDone: (account: AccountDto) => void;
  onCancel: () => void;
}

function Field({
  field,
  value,
  onChange,
  keepSecret,
  autoFocus,
}: {
  field: CredentialField;
  value: string;
  onChange: (v: string) => void;
  keepSecret: boolean;
  autoFocus?: boolean;
}) {
  const id = `acct-${field.key}`;
  return (
    <label className="field" htmlFor={id}>
      <span className="field-label">{field.label}</span>
      {field.type === 'select' ? (
        <select
          id={id}
          className="input"
          value={value || field.defaultValue || ''}
          onChange={(e) => onChange(e.target.value)}
        >
          {field.options?.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ) : (
        <input
          id={id}
          className="input"
          type={
            field.type === 'secret'
              ? 'password'
              : field.type === 'email'
                ? 'email'
                : field.type === 'number'
                  ? 'number'
                  : 'text'
          }
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={keepSecret ? 'Leave blank to keep the saved one' : field.placeholder}
          required={field.required && !keepSecret}
          autoComplete={
            field.type === 'secret' ? 'new-password' : field.type === 'email' ? 'email' : 'off'
          }
          spellCheck={false}
          autoFocus={autoFocus}
          {...(field.type === 'number' ? { min: 1, max: 65535 } : {})}
        />
      )}
      {field.help && <span className="field-help">{field.help}</span>}
    </label>
  );
}

/** Sign-in form for providers that use a password, built from the provider's account fields. */
export function PasswordAccountForm({
  provider,
  account,
  initial,
  openServerSettings,
  autoFocusKey,
  onDone,
  onCancel,
}: Props) {
  const qc = useQueryClient();
  const toast = useToast();
  const [values, setValues] = useState<Record<string, string>>(() => ({
    ...(account?.settings ?? {}),
    ...(initial ?? {}),
  }));
  const set = (key: string, value: string) => setValues((v) => ({ ...v, [key]: value }));
  const fields = provider.accountFields;
  const main = fields.filter((f) => f.group !== 'server');
  const server = fields.filter((f) => f.group === 'server');

  const save = useMutation({
    mutationFn: () =>
      account
        ? api.post<AccountDto>(`/accounts/${account.id}/credentials`, { values })
        : api.post<AccountDto>('/accounts/connect-password', { providerId: provider.id, values }),
    onSuccess: (row) => {
      void qc.invalidateQueries({ queryKey: keys.accounts });
      toast(account ? 'Saved. Syncing now.' : `Connected ${row.email}. Syncing now.`);
      onDone(row);
    },
  });

  return (
    <form
      className={styles.editor}
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      {main.map((f) => (
        <Field
          key={f.key}
          field={f}
          value={values[f.key] ?? ''}
          onChange={(v) => set(f.key, v)}
          keepSecret={Boolean(account) && f.secret}
          autoFocus={f.key === autoFocusKey}
        />
      ))}
      {server.length > 0 && (
        <details className={styles.serverSettings} open={openServerSettings || undefined}>
          <summary>Server settings</summary>
          <p className="field-help">
            {values.imapHost
              ? 'Change these only if sign-in fails.'
              : "Leave these blank to try imap. and smtp. at your address's domain."}{' '}
            Your mail provider or IT department lists the right values, often under "IMAP settings".
          </p>
          <div className={styles.serverGrid}>
            {server.map((f) => (
              <Field
                key={f.key}
                field={f}
                value={values[f.key] ?? ''}
                onChange={(v) => set(f.key, v)}
                keepSecret={false}
              />
            ))}
          </div>
        </details>
      )}
      {save.error && (
        <p className={`${styles.statusMessage} ${styles.statusError}`} role="alert">
          {save.error.message}
        </p>
      )}
      <div className={styles.formActions}>
        <button className="btn btn-primary" type="submit" disabled={save.isPending}>
          {save.isPending && <span className="spinner" />}
          {save.isPending ? 'Checking sign-in…' : account ? 'Save' : 'Connect'}
        </button>
        <button className="btn" type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
