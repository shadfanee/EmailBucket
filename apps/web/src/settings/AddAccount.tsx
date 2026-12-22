import { useState, type ReactNode } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { DiscoveryDto, ProviderDto } from '@emailbucket/core/api';
import { api } from '../api/client';
import { Icon, ProviderIcon } from '../components/Icon';
import { PasswordAccountForm } from './PasswordAccountForm';
import { ProviderSetup, richText } from './ProviderSetup';
import { useOAuthPopup } from './useOAuthPopup';
import styles from './Settings.module.css';

type Step =
  | { kind: 'email' }
  | { kind: 'found'; result: DiscoveryDto }
  | { kind: 'password'; result: DiscoveryDto | null; provider: ProviderDto }
  | { kind: 'manual' }
  | { kind: 'setup'; result: DiscoveryDto | null; provider: ProviderDto };

function sourceText(result: DiscoveryDto): string {
  const p = result.password;
  if (!p) return '';
  switch (p.source) {
    case 'autoconfig':
      return `Found the servers for ${result.domain} in its setup file: ${p.summary}. Enter the password to finish.`;
    case 'directory':
      return `Found the servers for ${result.domain} in Mozilla's directory of mail providers: ${p.summary}. Enter the password to finish.`;
    case 'dns':
      return `Found the servers for ${result.domain} in its DNS records: ${p.summary}. Enter the password to finish.`;
    case 'probe':
      return `${p.summary} answered for ${result.domain}. Enter the password to check that it signs in.`;
    default:
      return `Couldn't find server settings for ${result.domain}, so the usual names are filled in below. If sign-in fails, ask your mail provider or IT department for the IMAP and SMTP settings.`;
  }
}

/**
 * "Add account": starts from the email address, works out the provider and
 * server settings, and only asks for what's left (usually just the password).
 */
export function AddAccountPanel({
  providers,
  onClose,
}: {
  providers: ProviderDto[];
  onClose: () => void;
}) {
  const startOAuth = useOAuthPopup();
  const [email, setEmail] = useState('');
  const [step, setStep] = useState<Step>({ kind: 'email' });
  const byId = new Map(providers.map((p) => [p.id, p]));
  const visible = providers.filter((p) => !p.hidden);
  const oauthNames = visible.filter((p) => p.authType === 'oauth2').map((p) => p.displayName);

  const discover = useMutation({
    mutationFn: (address: string) =>
      api.post<DiscoveryDto>('/accounts/discover', { email: address }),
    onSuccess: (result) => {
      setEmail(result.email);
      const pw = result.password && byId.get(result.password.providerId);
      if (!result.match && pw && !result.password?.oauthOnly) {
        setStep({ kind: 'password', result, provider: pw });
      } else {
        setStep({ kind: 'found', result });
      }
    },
  });

  const oauth = (provider: ProviderDto, result: DiscoveryDto | null = null) => {
    if (!provider.configured) {
      setStep({ kind: 'setup', result, provider });
      return;
    }
    const address = result?.email;
    void startOAuth('/accounts/connect', {
      providerId: provider.id,
      ...(address ? { email: address } : {}),
    });
    onClose();
  };

  const back = () => {
    discover.reset();
    setStep({ kind: 'email' });
  };

  const footer = (
    <div className={styles.addFooter}>
      {step.kind !== 'email' && (
        <button type="button" className={styles.linkButton} onClick={back}>
          Use a different address
        </button>
      )}
      {step.kind !== 'manual' && (
        <button
          type="button"
          className={styles.linkButton}
          onClick={() => setStep({ kind: 'manual' })}
        >
          Choose the provider yourself
        </button>
      )}
    </div>
  );

  let body: ReactNode;
  if (step.kind === 'email') {
    body = (
      <form
        className={styles.addEmail}
        onSubmit={(e) => {
          e.preventDefault();
          if (email.trim()) discover.mutate(email.trim());
        }}
      >
        <label className="field" htmlFor="add-email">
          <span className="field-label">Email address</span>
          <input
            id="add-email"
            className="input"
            type="email"
            autoComplete="email"
            spellCheck={false}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@example.com"
            required
            autoFocus
          />
          <span className="field-help">
            EmailBucket looks up how this address signs in and which servers it uses.
          </span>
        </label>
        {discover.error && (
          <p className={`${styles.inlineNote} ${styles.statusError}`} role="alert">
            {discover.error.message}
          </p>
        )}
        <div className={styles.formActions}>
          <button className="btn btn-primary" type="submit" disabled={discover.isPending}>
            {discover.isPending && <span className="spinner" />}
            {discover.isPending ? 'Looking it up…' : 'Continue'}
          </button>
          <button className="btn" type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    );
  } else if (step.kind === 'setup') {
    const { result, provider } = step;
    const done = () => setStep(result ? { kind: 'found', result } : { kind: 'manual' });
    body = (
      <div className={styles.addSetup}>
        <p className={styles.addIntro}>
          <strong>One-time {provider.displayName} setup.</strong> Do this once, from any one of your
          accounts. After that, every {provider.displayName} account just signs in.
        </p>
        <ProviderSetup provider={provider} onSaved={done} onCancel={done} hideDescription />
      </div>
    );
  } else if (step.kind === 'manual') {
    body = (
      <div className={styles.providerChoices} role="list">
        {visible.map((p) => (
          <button
            key={p.id}
            role="listitem"
            className={styles.providerChoice}
            onClick={() =>
              p.authType === 'oauth2'
                ? oauth(p)
                : setStep({ kind: 'password', result: null, provider: p })
            }
          >
            <ProviderIcon svg={p.icon} />
            <span>{p.displayName}</span>
            {p.authType === 'oauth2' && !p.configured && (
              <span className={styles.menuHint}>Set up first</span>
            )}
          </button>
        ))}
      </div>
    );
  } else if (step.kind === 'password') {
    const { result, provider } = step;
    body = (
      <>
        <p className={styles.addIntro} role="status">
          {result ? sourceText(result) : provider.description}
        </p>
        {result?.password?.passwordHelp && (
          <div className={styles.passwordHelp}>
            <p>{result.password.passwordHelp.text}</p>
            <div className={styles.formActions}>
              {result.password.passwordHelp.links.map((l, i) => (
                <a
                  key={l.url}
                  className={`btn btn-sm ${i === 0 ? 'btn-primary' : ''}`}
                  href={l.url}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {l.label} <Icon name="external" size={12} />
                </a>
              ))}
            </div>
          </div>
        )}
        <PasswordAccountForm
          key={result?.email ?? provider.id}
          provider={provider}
          initial={result ? { email: result.email, ...(result.password?.values ?? {}) } : undefined}
          openServerSettings={!result || result.password?.source === 'guess'}
          autoFocusKey={result ? 'password' : 'email'}
          onDone={onClose}
          onCancel={onClose}
        />
      </>
    );
  } else {
    const { result } = step;
    const match = result.match && byId.get(result.match.providerId);
    const pw = result.password && byId.get(result.password.providerId);
    const usePassword = () => pw && setStep({ kind: 'password', result, provider: pw });
    body = (
      <div className={styles.addFound}>
        {result.receivesMail === false && (
          <p className={`${styles.inlineNote} ${styles.statusWarn}`} role="alert">
            {result.domain} doesn't appear to receive email. Check the spelling, or go on if you're
            sure it's right.
          </p>
        )}
        {match && result.match ? (
          <>
            <div className={styles.foundCard}>
              <ProviderIcon svg={match.icon} />
              <div>
                <strong>{result.email}</strong>
                <span>
                  {result.match.via === 'domain'
                    ? `Signs in with ${match.displayName}.`
                    : `${result.domain}'s mail is hosted by ${match.displayName}, so it signs in there.`}
                </span>
              </div>
            </div>
            {!match.configured && (
              <p className={styles.addIntro}>
                {match.displayName} needs a one-time setup first (about 10 minutes, guided step by
                step). After that, this and every other {match.displayName} account just signs in.
                {!result.match.passwordFallback &&
                  ` ${match.displayName} doesn't accept passwords from mail apps, so this is the only way to add this address.`}
              </p>
            )}
            {match.configured && match.signInNote && (
              <p className={`${styles.inlineNote} ${styles.noteInfo}`}>
                {richText(match.signInNote)}
              </p>
            )}
            <div className={styles.formActions}>
              <button className="btn btn-primary" onClick={() => oauth(match, result)}>
                {match.configured ? (
                  <>
                    Sign in with {match.displayName} <Icon name="external" size={13} />
                  </>
                ) : (
                  `Set up ${match.displayName}`
                )}
              </button>
              {result.match.passwordFallback && pw && (
                <button className="btn" onClick={usePassword}>
                  Use an app password instead
                </button>
              )}
            </div>
          </>
        ) : result.password?.oauthOnly && pw ? (
          <>
            <p className={styles.addIntro}>
              {result.domain} only lets mail apps sign in through its own sign-in page
              {oauthNames.length > 0 &&
                `, which EmailBucket supports for ${oauthNames.join(' and ')}`}
              . If your provider offers app passwords, you can try one.
            </p>
            <div className={styles.formActions}>
              <button className="btn" onClick={usePassword}>
                Try a password
              </button>
            </div>
          </>
        ) : pw ? (
          <div className={styles.formActions}>
            <button className="btn btn-primary" onClick={usePassword}>
              Continue with a password
            </button>
          </div>
        ) : (
          <p className={styles.addIntro}>
            No way to add {result.email} was found. Choose the provider yourself below.
          </p>
        )}
      </div>
    );
  }

  return (
    <section className={styles.group} aria-labelledby="add-account-title">
      <header className={styles.groupHead}>
        <h3 className={styles.groupTitle} id="add-account-title">
          Add an account
        </h3>
        <button
          className="btn btn-sm btn-ghost btn-icon"
          onClick={onClose}
          aria-label="Close"
          title="Close"
        >
          <Icon name="x" size={14} />
        </button>
      </header>
      {body}
      {footer}
    </section>
  );
}
