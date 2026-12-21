import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { browserSupportsWebAuthn, startAuthentication } from '@simplewebauthn/browser';
import type { AuthStatusDto, RecoveryCodesDto, TotpEnrollmentDto } from '@emailbucket/core/api';
import { api, UNAUTHENTICATED_EVENT } from '../api/client';
import styles from './Auth.module.css';

export const authKey = ['auth'] as const;

/** Signs out, shows the sign-in screen, then drops every cached message and account. */
export function useSignOut() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post('/auth/logout'),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: authKey });
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== authKey[0] });
    },
  });
}

/** Shows the sign-in screens until the browser is fully signed in, then the app. */
export function AuthGate({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const status = useQuery({
    queryKey: authKey,
    queryFn: () => api.get<AuthStatusDto>('/auth/status'),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
  });
  // New recovery codes are shown once, before the app opens.
  const [codes, setCodes] = useState<string[] | null>(null);

  useEffect(() => {
    const onSignedOut = () => void qc.invalidateQueries({ queryKey: authKey });
    window.addEventListener(UNAUTHENTICATED_EVENT, onSignedOut);
    return () => window.removeEventListener(UNAUTHENTICATED_EVENT, onSignedOut);
  }, [qc]);

  const set = (next: AuthStatusDto) => {
    qc.setQueryData(authKey, next);
    if (next.stage === 'signed-in')
      void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'auth' });
  };

  if (status.isPending) return <div className={styles.wrap} aria-busy="true" />;
  if (status.isError) {
    return (
      <Panel title="Can't reach EmailBucket">
        <p className={styles.text}>{status.error.message}</p>
        <button className="btn" onClick={() => void status.refetch()}>
          Try again
        </button>
      </Panel>
    );
  }
  if (codes) return <RecoveryCodes codes={codes} onDone={() => setCodes(null)} />;

  switch (status.data.stage) {
    case 'setup':
      return <SetPassword onDone={set} />;
    case 'login':
      return <Login status={status.data} onDone={set} />;
    case 'second-factor':
      return <SecondFactor onDone={set} />;
    case 'enroll-totp':
      return (
        <EnrollTotp
          onDone={(c) => {
            setCodes(c);
            void qc.invalidateQueries({ queryKey: authKey });
          }}
        />
      );
    case 'signed-in':
      return <>{children}</>;
  }
}

function Panel({
  title,
  intro,
  children,
}: {
  title: string;
  intro?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={styles.wrap}>
      <div className={styles.panel}>
        <div className={styles.brand}>
          <img src="/favicon.svg" alt="" width={24} height={24} />
          <span>EmailBucket</span>
        </div>
        <h1 className={styles.title}>{title}</h1>
        {intro && <p className={styles.text}>{intro}</p>}
        {children}
      </div>
    </div>
  );
}

function ErrorLine({ error }: { error: Error | null }) {
  if (!error) return null;
  return (
    <p className={styles.error} role="alert">
      {error.message}
    </p>
  );
}

function SetPassword({ onDone }: { onDone: (s: AuthStatusDto) => void }) {
  const [setupCode, setSetupCode] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const mismatch = again.length > 0 && password !== again;
  const save = useMutation({
    mutationFn: () => api.post<AuthStatusDto>('/auth/setup', { setupCode, password }),
    onSuccess: onDone,
  });
  return (
    <Panel
      title="Protect EmailBucket with a password"
      intro="Anyone who can open this page can read your mail, so EmailBucket needs a password and an authenticator app."
    >
      <form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          if (!mismatch) save.mutate();
        }}
      >
        <label className="field">
          <span className="field-label">Setup code</span>
          <input
            className="input input-mono"
            value={setupCode}
            onChange={(e) => setSetupCode(e.target.value)}
            placeholder="XXXX-XXXX-XXXX"
            autoComplete="off"
            spellCheck={false}
            required
            autoFocus
          />
          <span className="field-help">
            It's in the server log: <code>docker compose logs server</code> (or the terminal running{' '}
            <code>npm run dev</code>). This proves you're at this machine.
          </span>
        </label>
        <label className="field">
          <span className="field-label">Password</span>
          <input
            className="input"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
            minLength={10}
            required
          />
          <span className="field-help">At least 10 characters. A few random words work well.</span>
        </label>
        <label className="field">
          <span className="field-label">Password again</span>
          <input
            className="input"
            type="password"
            value={again}
            onChange={(e) => setAgain(e.target.value)}
            autoComplete="new-password"
            required
            aria-invalid={mismatch}
          />
          {mismatch && <span className={styles.error}>The passwords don't match.</span>}
        </label>
        <ErrorLine error={save.error} />
        <button className="btn btn-primary" type="submit" disabled={save.isPending || mismatch}>
          {save.isPending && <span className="spinner" />}
          Continue
        </button>
      </form>
    </Panel>
  );
}

function Login({ status, onDone }: { status: AuthStatusDto; onDone: (s: AuthStatusDto) => void }) {
  const [password, setPassword] = useState('');
  const login = useMutation({
    mutationFn: () => api.post<AuthStatusDto>('/auth/login', { password }),
    onSuccess: onDone,
  });
  const passkey = usePasskeyLogin(onDone);
  const canPasskey = status.passkeys && browserSupportsWebAuthn();
  return (
    <Panel title="Sign in">
      {canPasskey && (
        <>
          <button
            className="btn btn-primary"
            onClick={() => passkey.mutate()}
            disabled={passkey.isPending}
          >
            {passkey.isPending && <span className="spinner" />}
            Sign in with a passkey
          </button>
          <ErrorLine error={passkey.error} />
          <div className={styles.or}>or</div>
        </>
      )}
      <form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          login.mutate();
        }}
      >
        <label className="field">
          <span className="field-label">Password</span>
          <input
            className="input"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            required
            autoFocus={!canPasskey}
          />
        </label>
        <ErrorLine error={login.error} />
        <button
          className={`btn ${canPasskey ? '' : 'btn-primary'}`}
          type="submit"
          disabled={login.isPending}
        >
          {login.isPending && <span className="spinner" />}
          Continue
        </button>
      </form>
      <p className={styles.small}>
        Locked out? On this machine run <code>npm run reset-login</code>, or in Docker{' '}
        <code>docker compose exec server node server/reset-login.js --yes</code>, then restart the
        server. Your mail is kept.
      </p>
    </Panel>
  );
}

function usePasskeyLogin(onDone: (s: AuthStatusDto) => void) {
  return useMutation({
    mutationFn: async () => {
      const optionsJSON = await api.post<Parameters<typeof startAuthentication>[0]['optionsJSON']>(
        '/auth/passkey/login/options',
      );
      let credential;
      try {
        credential = await startAuthentication({ optionsJSON });
      } catch (err) {
        throw new Error(passkeyMessage(err));
      }
      return api.post<AuthStatusDto>('/auth/passkey/login', credential);
    },
    onSuccess: onDone,
  });
}

export function passkeyMessage(err: unknown): string {
  const name = (err as { name?: string }).name;
  if (name === 'NotAllowedError') return 'The passkey prompt was closed or timed out.';
  if (name === 'InvalidStateError') return 'This passkey is already added.';
  if (name === 'SecurityError')
    return 'Passkeys need https, or http://localhost. Open EmailBucket at its PUBLIC_URL.';
  return (err as Error).message || 'The passkey did not work.';
}

function SecondFactor({ onDone }: { onDone: (s: AuthStatusDto) => void }) {
  const [useRecovery, setUseRecovery] = useState(false);
  const [code, setCode] = useState('');
  const verify = useMutation({
    mutationFn: () =>
      api.post<AuthStatusDto & { recoveryCodesLeft?: number }>(
        useRecovery ? '/auth/recovery' : '/auth/totp/verify',
        { code },
      ),
    onSuccess: onDone,
    onError: () => setCode(''),
  });
  return (
    <Panel
      title={useRecovery ? 'Enter a recovery code' : 'Enter the code from your authenticator app'}
      intro={
        useRecovery
          ? 'Each recovery code works once.'
          : 'Open your authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Aegis…) and type the 6-digit code for EmailBucket.'
      }
    >
      <form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          verify.mutate();
        }}
      >
        <input
          key={String(useRecovery)}
          className={`input input-mono ${styles.codeInput}`}
          value={code}
          onChange={(e) => {
            const v = e.target.value;
            setCode(v);
            if (!useRecovery && /^\d{6}$/.test(v.replace(/\s/g, '')) && !verify.isPending) {
              // Submit as soon as six digits are in.
              setTimeout(() => verify.mutate(), 0);
            }
          }}
          inputMode={useRecovery ? 'text' : 'numeric'}
          autoComplete="one-time-code"
          placeholder={useRecovery ? 'XXXXX-XXXXX-XXXXX' : '123 456'}
          aria-label={useRecovery ? 'Recovery code' : 'Authenticator code'}
          spellCheck={false}
          autoFocus
          required
        />
        <ErrorLine error={verify.error} />
        <button className="btn btn-primary" type="submit" disabled={verify.isPending}>
          {verify.isPending && <span className="spinner" />}
          Sign in
        </button>
      </form>
      <button
        className={`btn btn-ghost btn-sm ${styles.link}`}
        onClick={() => {
          setUseRecovery(!useRecovery);
          setCode('');
          verify.reset();
        }}
      >
        {useRecovery
          ? 'Use the authenticator app instead'
          : "Can't use your authenticator? Use a recovery code"}
      </button>
    </Panel>
  );
}

/** Set up an authenticator app: scan, then confirm with a code. Also used from Settings. */
export function TotpSetup({
  onDone,
  cancel,
}: {
  onDone: (codes: string[]) => void;
  cancel?: ReactNode;
}) {
  const [code, setCode] = useState('');
  const begin = useQuery({
    queryKey: ['totp-begin'],
    queryFn: () => api.post<TotpEnrollmentDto>('/auth/totp/begin'),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const confirm = useMutation({
    mutationFn: () => api.post<RecoveryCodesDto>('/auth/totp/confirm', { code }),
    onSuccess: (r) => onDone(r.codes),
    onError: () => setCode(''),
  });
  if (begin.isPending) return <span className="spinner" />;
  if (begin.isError) return <ErrorLine error={begin.error} />;
  const { qrSvg, secret } = begin.data;
  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        confirm.mutate();
      }}
    >
      <ol className={styles.steps}>
        <li>Open an authenticator app on your phone and add a new account.</li>
        <li>Scan this code:</li>
      </ol>
      {/* The SVG comes from our own server (the qrcode library), never from mail. */}
      <div
        className={styles.qr}
        dangerouslySetInnerHTML={{ __html: qrSvg }}
        role="img"
        aria-label="QR code"
      />
      <details className={styles.small}>
        <summary>Can't scan? Enter this key instead</summary>
        <code className={styles.secret}>{secret.match(/.{1,4}/g)?.join(' ')}</code>
      </details>
      <label className="field">
        <span className="field-label">Then type the 6-digit code it shows</span>
        <input
          className={`input input-mono ${styles.codeInput}`}
          value={code}
          onChange={(e) => setCode(e.target.value)}
          inputMode="numeric"
          autoComplete="one-time-code"
          placeholder="123 456"
          required
        />
      </label>
      <ErrorLine error={confirm.error} />
      <div className={styles.row}>
        {cancel}
        <button className="btn btn-primary" type="submit" disabled={confirm.isPending}>
          {confirm.isPending && <span className="spinner" />}
          Turn on
        </button>
      </div>
    </form>
  );
}

function EnrollTotp({ onDone }: { onDone: (codes: string[]) => void }) {
  return (
    <Panel
      title="Add an authenticator app"
      intro="After your password, EmailBucket asks for a code from your phone, so a leaked password alone isn't enough."
    >
      <TotpSetup onDone={onDone} />
    </Panel>
  );
}

export function RecoveryCodeList({ codes }: { codes: string[] }) {
  const text = codes.join('\n');
  return (
    <>
      <ul className={styles.codes}>
        {codes.map((c) => (
          <li key={c}>
            <code>{c}</code>
          </li>
        ))}
      </ul>
      <div className={styles.row}>
        <button className="btn btn-sm" onClick={() => void navigator.clipboard.writeText(text)}>
          Copy
        </button>
        <a
          className="btn btn-sm"
          download="emailbucket-recovery-codes.txt"
          href={`data:text/plain;charset=utf-8,${encodeURIComponent(
            `EmailBucket recovery codes\nEach works once, instead of an authenticator code.\n\n${text}\n`,
          )}`}
        >
          Download
        </a>
      </div>
    </>
  );
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const [saved, setSaved] = useState(false);
  return (
    <Panel
      title="Save your recovery codes"
      intro="If you lose your phone, each of these codes lets you sign in once. They're shown only now: store them in a password manager or print them."
    >
      <RecoveryCodeList codes={codes} />
      <label className={styles.check}>
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        <span>I've saved these codes</span>
      </label>
      <button className="btn btn-primary" disabled={!saved} onClick={onDone}>
        Open EmailBucket
      </button>
    </Panel>
  );
}
