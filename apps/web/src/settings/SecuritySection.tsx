import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { browserSupportsWebAuthn, startRegistration } from '@simplewebauthn/browser';
import type { RecoveryCodesDto, SecurityDto } from '@emailbucket/core/api';
import { api } from '../api/client';
import { formatRelative } from '../lib/format';
import { useToast } from '../components/Toast';
import { authKey, passkeyMessage, RecoveryCodeList, TotpSetup, useSignOut } from '../auth/AuthGate';
import { SectionHead } from './ui';
import styles from './Settings.module.css';

const securityKey = ['security'] as const;

const METHOD_LABEL: Record<string, string> = {
  'password+totp': 'Password and authenticator',
  'password+recovery': 'Password and recovery code',
  passkey: 'Passkey',
  setup: 'First setup',
  password: 'Password (not finished)',
};

function describeAgent(ua: string | null): string {
  if (!ua) return 'Unknown browser';
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\//.test(ua)
      ? 'Firefox'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Browser';
  const os = /Windows/.test(ua)
    ? 'Windows'
    : /Android/.test(ua)
      ? 'Android'
      : /iPhone|iPad/.test(ua)
        ? 'iOS'
        : /Mac OS X/.test(ua)
          ? 'macOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : '';
  return os ? `${browser} on ${os}` : browser;
}

/** A small dialog that asks for the password before a sensitive change. */
function PasswordDialog({
  title,
  confirmLabel,
  danger,
  onSubmit,
  onClose,
}: {
  title: string;
  confirmLabel: string;
  danger?: boolean;
  onSubmit: (password: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [password, setPassword] = useState('');
  const run = useMutation({ mutationFn: () => onSubmit(password), onSuccess: onClose });
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog ref={ref} className={styles.passwordDialog} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          run.mutate();
        }}
      >
        <h3 className={styles.groupTitle}>{title}</h3>
        <label className="field">
          <span className="field-label">Your password</span>
          <input
            className="input"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            autoFocus
          />
        </label>
        {run.error && (
          <p className="field-help" style={{ color: 'var(--danger)' }} role="alert">
            {run.error.message}
          </p>
        )}
        <div className={styles.formActions}>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
          <button
            className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`}
            type="submit"
            disabled={run.isPending}
          >
            {run.isPending && <span className="spinner" />}
            {confirmLabel}
          </button>
        </div>
      </form>
    </dialog>
  );
}

type Prompt = {
  title: string;
  confirmLabel: string;
  danger?: boolean;
  run: (password: string) => Promise<unknown>;
};

export function SecuritySection() {
  const qc = useQueryClient();
  const toast = useToast();
  const security = useQuery({
    queryKey: securityKey,
    queryFn: () => api.get<SecurityDto>('/auth/security'),
  });
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [newCodes, setNewCodes] = useState<string[] | null>(null);
  const [replacingTotp, setReplacingTotp] = useState(false);
  const refresh = () => void qc.invalidateQueries({ queryKey: securityKey });

  // Password change
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const change = useMutation({
    mutationFn: () => api.post('/auth/password', { current, next }),
    onSuccess: () => {
      setCurrent('');
      setNext('');
      setAgain('');
      toast('Password changed. Other browsers were signed out.');
      refresh();
    },
  });

  // Passkeys
  const [keyName, setKeyName] = useState('');
  const addPasskey = useMutation({
    mutationFn: async () => {
      const optionsJSON = await api.post<Parameters<typeof startRegistration>[0]['optionsJSON']>(
        '/auth/passkey/register/options',
      );
      let credential;
      try {
        credential = await startRegistration({ optionsJSON });
      } catch (err) {
        throw new Error(passkeyMessage(err));
      }
      await api.post('/auth/passkey/register', { name: keyName || 'Passkey', credential });
    },
    onSuccess: () => {
      setKeyName('');
      toast('Passkey added');
      refresh();
      void qc.invalidateQueries({ queryKey: authKey });
    },
    onError: (err) => toast(err.message, 'error'),
  });

  const signOut = useSignOut();
  const signOutOthers = useMutation({
    mutationFn: () => api.post<{ removed: number }>('/auth/sessions/others/revoke'),
    onSuccess: (r) => {
      toast(
        r.removed
          ? `Signed out ${r.removed} other session${r.removed === 1 ? '' : 's'}`
          : 'No other sessions',
      );
      refresh();
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.del(`/auth/sessions/${id}`),
    onSuccess: refresh,
    onError: (err) => toast(err.message, 'error'),
  });

  const data = security.data;
  const mismatch = again.length > 0 && next !== again;
  const webauthn = browserSupportsWebAuthn();

  return (
    <>
      <SectionHead
        title="Security"
        description="How you sign in to EmailBucket. Mail accounts are under Accounts."
        action={
          <button className="btn" onClick={() => signOut.mutate()} disabled={signOut.isPending}>
            Sign out
          </button>
        }
      />

      <div className={styles.group}>
        <header className={styles.groupHead}>
          <h3 className={styles.groupTitle}>Passkeys</h3>
        </header>
        <div className={styles.groupBody}>
          <p className="field-help">
            Sign in with your fingerprint, face, PIN or phone instead of the password and code.
            Passkeys work at <code>http://localhost</code> and on https addresses.
          </p>
          {webauthn ? (
            <form
              className={styles.copyRow}
              onSubmit={(e) => {
                e.preventDefault();
                addPasskey.mutate();
              }}
            >
              <input
                className="input"
                placeholder="Name, e.g. Laptop or Phone"
                value={keyName}
                maxLength={64}
                onChange={(e) => setKeyName(e.target.value)}
              />
              <button className="btn btn-primary" type="submit" disabled={addPasskey.isPending}>
                {addPasskey.isPending && <span className="spinner" />}
                Add a passkey
              </button>
            </form>
          ) : (
            <p className="field-help">This browser doesn't support passkeys.</p>
          )}
        </div>
        {data?.passkeys.map((p) => (
          <div key={p.id} className={styles.row}>
            <div className={styles.rowMain}>
              <span className={styles.rowTitle}>{p.name}</span>
              <span className={styles.rowSub}>
                Added {formatRelative(p.createdAt)} ·{' '}
                {p.lastUsedAt ? `used ${formatRelative(p.lastUsedAt)}` : 'not used yet'}
              </span>
            </div>
            <div className={styles.rowActions}>
              <button
                className="btn btn-sm"
                onClick={() =>
                  setPrompt({
                    title: `Remove the passkey "${p.name}"?`,
                    confirmLabel: 'Remove',
                    danger: true,
                    run: (password) =>
                      api
                        .post(`/auth/passkeys/${encodeURIComponent(p.id)}/remove`, { password })
                        .then(() => {
                          refresh();
                          void qc.invalidateQueries({ queryKey: authKey });
                        }),
                  })
                }
              >
                Remove
              </button>
            </div>
          </div>
        ))}
      </div>

      <div className={styles.group}>
        <header className={styles.groupHead}>
          <h3 className={styles.groupTitle}>Authenticator app</h3>
          <span className="faint" style={{ fontSize: 'var(--fs-sm)' }}>
            {data?.totpEnabled ? 'On' : 'Off'}
          </span>
        </header>
        <div className={styles.groupBody}>
          {replacingTotp ? (
            <TotpSetup
              onDone={(codes) => {
                setReplacingTotp(false);
                setNewCodes(codes);
                toast('New authenticator app set up');
                refresh();
              }}
              cancel={
                <button className="btn" type="button" onClick={() => setReplacingTotp(false)}>
                  Cancel
                </button>
              }
            />
          ) : (
            <div className={styles.toggleRow}>
              <div>
                <div className="field-label">Moving to a new phone?</div>
                <div className="field-help">
                  Set up the new phone here. The old one keeps working until the new one is
                  confirmed. New recovery codes are made too.
                </div>
              </div>
              <button
                className="btn"
                onClick={() =>
                  setPrompt({
                    title: 'Set up a new authenticator app',
                    confirmLabel: 'Continue',
                    run: async (password) => {
                      // Starts the setup on the server with the password; TotpSetup then shows the QR.
                      const res = await api.post('/auth/totp/begin', { password });
                      qc.setQueryData(['totp-begin'], res);
                      setReplacingTotp(true);
                    },
                  })
                }
              >
                Replace
              </button>
            </div>
          )}
        </div>
      </div>

      <div className={styles.group}>
        <header className={styles.groupHead}>
          <h3 className={styles.groupTitle}>Recovery codes</h3>
          <span className="faint" style={{ fontSize: 'var(--fs-sm)' }}>
            {data ? `${data.recoveryCodesLeft} left` : ''}
          </span>
        </header>
        <div className={styles.groupBody}>
          {newCodes ? (
            <>
              <p className="field-help">
                Save these now: they're shown only once. The old codes no longer work.
              </p>
              <RecoveryCodeList codes={newCodes} />
              <div className={styles.formActions}>
                <button className="btn" onClick={() => setNewCodes(null)}>
                  Done
                </button>
              </div>
            </>
          ) : (
            <div className={styles.toggleRow}>
              <div className="field-help">
                Each code signs you in once if you can't use your authenticator app.
                {data && data.recoveryCodesLeft < 4 && ' You are running low: make new ones.'}
              </div>
              <button
                className="btn"
                onClick={() =>
                  setPrompt({
                    title: 'Make new recovery codes?',
                    confirmLabel: 'Make new codes',
                    run: (password) =>
                      api.post<RecoveryCodesDto>('/auth/recovery-codes', { password }).then((r) => {
                        setNewCodes(r.codes);
                        refresh();
                      }),
                  })
                }
              >
                Make new codes
              </button>
            </div>
          )}
        </div>
      </div>

      <div className={styles.group}>
        <header className={styles.groupHead}>
          <h3 className={styles.groupTitle}>Password</h3>
        </header>
        <form
          className={styles.groupBody}
          onSubmit={(e) => {
            e.preventDefault();
            if (!mismatch) change.mutate();
          }}
        >
          <label className="field">
            <span className="field-label">Current password</span>
            <input
              className="input"
              type="password"
              autoComplete="current-password"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
              required
            />
          </label>
          <label className="field">
            <span className="field-label">New password</span>
            <input
              className="input"
              type="password"
              autoComplete="new-password"
              minLength={10}
              value={next}
              onChange={(e) => setNext(e.target.value)}
              required
            />
          </label>
          <label className="field">
            <span className="field-label">New password again</span>
            <input
              className="input"
              type="password"
              autoComplete="new-password"
              value={again}
              onChange={(e) => setAgain(e.target.value)}
              required
              aria-invalid={mismatch}
            />
            {mismatch && (
              <span className="field-help" style={{ color: 'var(--danger)' }}>
                The passwords don't match.
              </span>
            )}
          </label>
          {change.error && (
            <p className="field-help" style={{ color: 'var(--danger)' }} role="alert">
              {change.error.message}
            </p>
          )}
          <div className={styles.formActions}>
            <button
              className="btn btn-primary"
              type="submit"
              disabled={change.isPending || mismatch}
            >
              {change.isPending && <span className="spinner" />}
              Change password
            </button>
          </div>
        </form>
      </div>

      <div className={styles.group}>
        <header className={styles.groupHead}>
          <h3 className={styles.groupTitle}>Signed-in browsers</h3>
          <button
            className="btn btn-sm"
            onClick={() => signOutOthers.mutate()}
            disabled={signOutOthers.isPending}
          >
            Sign out all others
          </button>
        </header>
        {data?.sessions.map((s) => (
          <div key={s.id} className={styles.row}>
            <div className={styles.rowMain}>
              <span className={styles.rowTitle}>
                {describeAgent(s.userAgent)}
                {s.current && ' (this browser)'}
              </span>
              <span className={styles.rowSub}>
                {METHOD_LABEL[s.method] ?? s.method} · signed in {formatRelative(s.createdAt)} ·
                active {formatRelative(s.lastSeenAt)}
                {s.ip ? ` · ${s.ip}` : ''}
              </span>
            </div>
            {!s.current && (
              <div className={styles.rowActions}>
                <button className="btn btn-sm" onClick={() => revoke.mutate(s.id)}>
                  Sign out
                </button>
              </div>
            )}
          </div>
        ))}
      </div>

      {prompt && (
        <PasswordDialog
          title={prompt.title}
          confirmLabel={prompt.confirmLabel}
          {...(prompt.danger ? { danger: true } : {})}
          onSubmit={prompt.run}
          onClose={() => setPrompt(null)}
        />
      )}
    </>
  );
}
