import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { AccountDto, ProviderDto } from '@emailbucket/core/api';
import { api } from '../api/client';
import { keys, useAccounts, useInvalidateMail, useProviders } from '../api/hooks';
import { formatRelative } from '../lib/format';
import { navigate } from '../lib/router';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Icon, ProviderIcon } from '../components/Icon';
import { useToast } from '../components/Toast';
import { PasswordAccountForm } from './PasswordAccountForm';
import { SectionHead } from './ui';
import styles from './Settings.module.css';

const COLORS = [
  '#3b82f6',
  '#2f9e6e',
  '#d9822b',
  '#c2417a',
  '#7c6cd6',
  '#0e9aa7',
  '#b8892f',
  '#6b7280',
];

/**
 * Opens the provider's consent screen in a popup. The popup is opened
 * synchronously (before the API call) so browsers don't block it.
 */
function useOAuthPopup() {
  const qc = useQueryClient();
  const toast = useToast();
  return async (path: string, body: object = {}) => {
    const popup = window.open('about:blank', 'emailbucket-oauth', 'width=520,height=700');
    try {
      const { authUrl } = await api.post<{ authUrl: string }>(path, body);
      if (popup) {
        popup.location.href = authUrl;
        const timer = setInterval(() => {
          if (popup.closed) {
            clearInterval(timer);
            void qc.invalidateQueries({ queryKey: keys.accounts });
          }
        }, 700);
      } else {
        window.location.href = authUrl;
      }
    } catch (err) {
      popup?.close();
      toast(err instanceof Error ? err.message : 'Could not start sign-in', 'error');
    }
  };
}

function StatusBadge({ account }: { account: AccountDto }) {
  if (account.syncPaused) return <span className="badge">Paused</span>;
  switch (account.status) {
    case 'syncing':
      return (
        <span className="badge">
          <span className="spinner" style={{ width: 10, height: 10 }} /> Syncing
        </span>
      );
    case 'needs_reauth':
      return <span className="badge badge-warn">Needs re-auth</span>;
    case 'error':
      return <span className="badge badge-error">Error</span>;
    default:
      return (
        <span className="badge badge-ok" title={account.lastSyncedAt ?? undefined}>
          <Icon name="check" size={12} /> Up to date
        </span>
      );
  }
}

function AddAccountMenu({
  providers,
  onPick,
}: {
  providers: ProviderDto[];
  onPick: (p: ProviderDto) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  const visible = providers.filter((p) => !p.hidden);
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button
        className="btn btn-primary"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <Icon name="plus" size={14} /> Add account
      </button>
      {open && (
        <div className={styles.menu} role="menu">
          {visible.map((p) => (
            <button
              key={p.id}
              role="menuitem"
              className={styles.menuItem}
              onClick={() => {
                setOpen(false);
                onPick(p);
              }}
            >
              <ProviderIcon svg={p.icon} />
              {p.displayName}
              {!p.configured && <span className={styles.menuHint}>Set up first</span>}
            </button>
          ))}
          {visible.length === 0 && <div className={styles.emptyRow}>No providers registered.</div>}
        </div>
      )}
    </div>
  );
}

function AccountEditor({ account, onDone }: { account: AccountDto; onDone: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState(account.displayName);
  const [color, setColor] = useState(account.color);
  const save = useMutation({
    mutationFn: () =>
      api.patch<AccountDto>(`/accounts/${account.id}`, { displayName: name, color }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.accounts });
      onDone();
    },
    onError: (err) => toast(err.message, 'error'),
  });
  return (
    <form
      className={styles.editor}
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <label className="field">
        <span className="field-label">Display name</span>
        <input
          className="input"
          value={name}
          maxLength={64}
          onChange={(e) => setName(e.target.value)}
          autoFocus
        />
      </label>
      <div className="field">
        <span className="field-label">Color</span>
        <div className={styles.swatches} role="radiogroup" aria-label="Account color">
          {COLORS.map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={c === color}
              aria-label={c}
              className={`${styles.swatch} ${c === color ? styles.swatchActive : ''}`}
              style={{ background: c }}
              onClick={() => setColor(c)}
            />
          ))}
        </div>
      </div>
      <div className={styles.formActions}>
        <button className="btn btn-primary" type="submit" disabled={save.isPending || !name.trim()}>
          Save
        </button>
        <button className="btn" type="button" onClick={onDone}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function AccountsSection() {
  const accounts = useAccounts();
  const providers = useProviders();
  const toast = useToast();
  const qc = useQueryClient();
  const invalidateMail = useInvalidateMail();
  const startOAuth = useOAuthPopup();
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<AccountDto | null>(null);
  const [connecting, setConnecting] = useState<ProviderDto | null>(null);
  const [signInFor, setSignInFor] = useState<string | null>(null);
  const providerMap = new Map((providers.data ?? []).map((p) => [p.id, p]));

  const refresh = () => void qc.invalidateQueries({ queryKey: keys.accounts });
  const patch = useMutation({
    mutationFn: ({ id, body }: { id: string; body: object }) => api.patch(`/accounts/${id}`, body),
    onSuccess: refresh,
    onError: (err) => toast(err.message, 'error'),
  });
  const syncNow = useMutation({
    mutationFn: (id: string) => api.post(`/accounts/${id}/sync`),
    onSuccess: () => setTimeout(refresh, 300),
    onError: (err) => toast(err.message, 'error'),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.del(`/accounts/${id}`),
    onSuccess: () => {
      invalidateMail();
      toast('Account removed');
    },
    onError: (err) => toast(err.message, 'error'),
  });

  const pickProvider = (p: ProviderDto) => {
    if (p.authType !== 'oauth2') {
      setConnecting(p);
      return;
    }
    if (!p.configured) {
      toast(`Add your ${p.displayName} OAuth credentials first.`);
      navigate('/settings/providers');
      return;
    }
    void startOAuth('/accounts/connect', { providerId: p.id });
  };

  const list = accounts.data ?? [];

  return (
    <>
      <SectionHead
        title="Accounts"
        description="Each account syncs on its own and keeps its own mail. Nothing is forwarded or merged at the provider."
        action={<AddAccountMenu providers={providers.data ?? []} onPick={pickProvider} />}
      />
      {connecting && (
        <div className={styles.group}>
          <header className={styles.groupHead}>
            <h3 className={styles.groupTitle}>Add {connecting.displayName}</h3>
          </header>
          {connecting.description && (
            <p className={styles.connectIntro}>{connecting.description}</p>
          )}
          <PasswordAccountForm
            provider={connecting}
            onDone={() => setConnecting(null)}
            onCancel={() => setConnecting(null)}
          />
        </div>
      )}
      <div className={styles.group}>
        {list.length === 0 && !connecting && (
          <div className={styles.emptyRow}>
            No accounts yet. Use <strong>Add account</strong> to connect Gmail, Outlook, or any
            other mailbox over IMAP. Gmail and Outlook need the provider's OAuth credentials under{' '}
            <a
              href="/settings/providers"
              onClick={(e) => (e.preventDefault(), navigate('/settings/providers'))}
            >
              Providers
            </a>{' '}
            first.
          </div>
        )}
        {list.map((a) => {
          const provider = providerMap.get(a.providerId);
          return (
            <div key={a.id}>
              <div className={styles.row}>
                <span className="dot" style={{ background: a.color, width: 10, height: 10 }} />
                <div className={styles.rowMain}>
                  <span className={styles.rowTitle}>{a.displayName}</span>
                  <span className={styles.rowSub}>
                    {a.displayName !== a.email && `${a.email} · `}
                    {a.providerName} · synced {formatRelative(a.lastSyncedAt)}
                  </span>
                </div>
                <StatusBadge account={a} />
                <div className={styles.rowActions}>
                  {a.status === 'needs_reauth' && provider?.authType === 'oauth2' ? (
                    <button
                      className="btn btn-sm btn-primary"
                      onClick={() => void startOAuth(`/accounts/${a.id}/reauth`)}
                    >
                      Re-authenticate
                    </button>
                  ) : a.status === 'needs_reauth' && provider?.accountFields.length ? (
                    <button className="btn btn-sm btn-primary" onClick={() => setSignInFor(a.id)}>
                      Enter password
                    </button>
                  ) : (
                    <button
                      className="btn btn-sm btn-ghost btn-icon"
                      onClick={() => syncNow.mutate(a.id)}
                      disabled={a.syncPaused || a.status === 'syncing'}
                      title="Sync now"
                      aria-label={`Sync ${a.displayName} now`}
                    >
                      <Icon name="refresh" size={14} />
                    </button>
                  )}
                  <button
                    className="btn btn-sm btn-ghost btn-icon"
                    onClick={() => patch.mutate({ id: a.id, body: { syncPaused: !a.syncPaused } })}
                    title={a.syncPaused ? 'Resume sync' : 'Pause sync'}
                    aria-label={
                      a.syncPaused
                        ? `Resume sync for ${a.displayName}`
                        : `Pause sync for ${a.displayName}`
                    }
                  >
                    <Icon name={a.syncPaused ? 'play' : 'pause'} size={14} />
                  </button>
                  <button
                    className="btn btn-sm btn-ghost"
                    onClick={() => setEditing(editing === a.id ? null : a.id)}
                  >
                    Edit
                  </button>
                  {provider?.authType === 'oauth2' && a.status !== 'needs_reauth' && (
                    <button
                      className="btn btn-sm btn-ghost"
                      onClick={() => void startOAuth(`/accounts/${a.id}/reauth`)}
                      title="Sign in again"
                    >
                      Re-auth
                    </button>
                  )}
                  {provider?.accountFields.length && a.status !== 'needs_reauth' ? (
                    <button
                      className="btn btn-sm btn-ghost"
                      onClick={() => setSignInFor(signInFor === a.id ? null : a.id)}
                      title="Password and server settings"
                    >
                      Sign-in
                    </button>
                  ) : null}
                  <button
                    className="btn btn-sm btn-ghost btn-danger"
                    onClick={() => setRemoving(a)}
                  >
                    Remove
                  </button>
                </div>
              </div>
              {(a.status === 'needs_reauth' || a.status === 'error') && a.statusMessage && (
                <p
                  className={`${styles.statusMessage} ${a.status === 'needs_reauth' ? styles.statusWarn : styles.statusError}`}
                >
                  {a.statusMessage}
                </p>
              )}
              {editing === a.id && <AccountEditor account={a} onDone={() => setEditing(null)} />}
              {signInFor === a.id && provider && (
                <PasswordAccountForm
                  provider={provider}
                  account={a}
                  onDone={() => setSignInFor(null)}
                  onCancel={() => setSignInFor(null)}
                />
              )}
            </div>
          );
        })}
      </div>
      <ConfirmDialog
        open={Boolean(removing)}
        title={`Remove ${removing?.displayName ?? 'account'}?`}
        message={`This deletes all locally stored mail and tokens for ${removing?.email ?? 'this account'}. Nothing is deleted at the provider.`}
        confirmLabel="Remove account"
        danger
        onConfirm={() => {
          if (removing) remove.mutate(removing.id);
          setRemoving(null);
        }}
        onCancel={() => setRemoving(null)}
      />
    </>
  );
}
