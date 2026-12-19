import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { AccountDto, MessageDetailDto } from '@emailbucket/core/api';
import { useMessage, useSend } from '../api/hooks';
import { formatLongDate } from '../lib/format';
import { ConfirmDialog } from './ConfirmDialog';
import { Icon } from './Icon';
import { useToast } from './Toast';
import styles from './Compose.module.css';

export type ComposeMode =
  { kind: 'new'; accountId?: string } | { kind: 'reply'; messageId: string };

interface Props {
  mode: ComposeMode;
  accounts: AccountDto[];
  onClose: () => void;
}

function splitList(value: string): string[] {
  return value
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function quoteBody(m: MessageDetailDto): string {
  let text = m.bodyText ?? '';
  if (!text && m.bodyHtml) {
    const doc = new DOMParser().parseFromString(m.bodyHtml, 'text/html');
    text = doc.body.innerText || doc.body.textContent || '';
  }
  const who = m.from?.name ? `${m.from.name} <${m.from.address}>` : (m.from?.address ?? 'someone');
  const quoted = text
    .trim()
    .split('\n')
    .map((l) => `> ${l}`)
    .join('\n');
  return `\n\nOn ${formatLongDate(m.receivedAt)}, ${who} wrote:\n${quoted}`;
}

export function Compose({ mode, accounts, onClose }: Props) {
  const replyId = mode.kind === 'reply' ? mode.messageId : null;
  const original = useMessage(replyId);
  const send = useSend();
  const toast = useToast();
  const ids = useId();

  const usable = useMemo(() => accounts.filter((a) => a.status !== 'needs_reauth'), [accounts]);
  const initialFrom =
    mode.kind === 'new' ? (mode.accountId ?? (usable.length === 1 ? usable[0]?.id : '')) : '';
  const [fromId, setFromId] = useState(initialFrom ?? '');
  const [to, setTo] = useState('');
  const [cc, setCc] = useState('');
  const [bcc, setBcc] = useState('');
  const [showCc, setShowCc] = useState(false);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const prefilled = useRef(false);
  const toRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  // Prefill replies once the original message has loaded.
  useEffect(() => {
    const m = original.data;
    if (!m || prefilled.current) return;
    prefilled.current = true;
    const account = accounts.find((a) => a.id === m.accountId);
    setFromId(m.accountId);
    const replyTo = m.folder === 'sent' ? m.to : m.from ? [m.from] : [];
    setTo(
      replyTo
        .map((a) => a.address)
        .filter((addr) => addr !== account?.email)
        .join(', '),
    );
    setSubject(/^\s*re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`);
    setBody(quoteBody(m));
    requestAnimationFrame(() => {
      bodyRef.current?.focus();
      bodyRef.current?.setSelectionRange(0, 0);
    });
  }, [original.data, accounts]);

  useEffect(() => {
    if (mode.kind === 'new') toRef.current?.focus();
  }, [mode.kind]);

  const dirty = Boolean(to || cc || bcc || subject || (body && mode.kind === 'new'));
  const requestClose = () => (dirty && mode.kind === 'new' ? setConfirmDiscard(true) : onClose());

  const submit = () => {
    setError(null);
    if (!fromId) return setError('Choose the account to send from.');
    const toList = splitList(to);
    if (!toList.length) return setError('Add at least one recipient.');
    send.mutate(
      {
        fromAccountId: fromId,
        to: toList,
        cc: splitList(cc),
        bcc: splitList(bcc),
        subject,
        body,
        bodyFormat: 'text',
        ...(replyId ? { replyToMessageId: replyId } : {}),
      },
      {
        onSuccess: (res) => {
          toast(`Sent from ${res.account.email}`);
          onClose();
        },
        onError: (err) => setError(err.message),
      },
    );
  };

  const fromAccount = accounts.find((a) => a.id === fromId);
  const isReply = mode.kind === 'reply';

  return (
    <div
      className={styles.panel}
      role="dialog"
      aria-modal="false"
      aria-labelledby={`${ids}-title`}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          requestClose();
        }
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          submit();
        }
      }}
    >
      <header className={styles.header}>
        <h2 id={`${ids}-title`} className={styles.title}>
          {isReply ? 'Reply' : 'New message'}
        </h2>
        <button
          className="btn btn-ghost btn-icon btn-sm"
          onClick={requestClose}
          aria-label="Close compose"
        >
          <Icon name="x" />
        </button>
      </header>

      <div className={styles.fields}>
        <label className={styles.row}>
          <span className={styles.label}>From</span>
          {isReply ? (
            <span className={styles.fixedFrom}>
              {fromAccount && <span className="dot" style={{ background: fromAccount.color }} />}
              {fromAccount ? `${fromAccount.displayName} · ${fromAccount.email}` : 'Loading…'}
            </span>
          ) : (
            <span className={styles.fromSelect}>
              {fromAccount && <span className="dot" style={{ background: fromAccount.color }} />}
              <select
                className={styles.bare}
                value={fromId}
                onChange={(e) => setFromId(e.target.value)}
                required
                aria-invalid={!fromId && Boolean(error)}
              >
                <option value="" disabled>
                  Choose account…
                </option>
                {usable.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.displayName === a.email ? a.email : `${a.displayName} · ${a.email}`}
                  </option>
                ))}
              </select>
            </span>
          )}
        </label>
        <label className={styles.row}>
          <span className={styles.label}>To</span>
          <input
            ref={toRef}
            className={styles.bare}
            value={to}
            onChange={(e) => setTo(e.target.value)}
            placeholder="name@example.com, …"
          />
          {!showCc && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowCc(true)}>
              Cc/Bcc
            </button>
          )}
        </label>
        {showCc && (
          <>
            <label className={styles.row}>
              <span className={styles.label}>Cc</span>
              <input className={styles.bare} value={cc} onChange={(e) => setCc(e.target.value)} />
            </label>
            <label className={styles.row}>
              <span className={styles.label}>Bcc</span>
              <input className={styles.bare} value={bcc} onChange={(e) => setBcc(e.target.value)} />
            </label>
          </>
        )}
        <label className={styles.row}>
          <span className={styles.label}>Subject</span>
          <input
            className={styles.bare}
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
          />
        </label>
      </div>

      <textarea
        ref={bodyRef}
        className={styles.body}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        aria-label="Message body"
        placeholder="Write your message…"
      />

      <footer className={styles.footer}>
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
        <span className="faint" style={{ fontSize: 'var(--fs-xs)' }}>
          <span className="kbd">Ctrl</span> <span className="kbd">Enter</span> to send
        </span>
        <button className="btn btn-primary" onClick={submit} disabled={send.isPending}>
          {send.isPending ? <span className="spinner" /> : <Icon name="send" size={14} />}
          Send
        </button>
      </footer>

      <ConfirmDialog
        open={confirmDiscard}
        title="Discard this message?"
        message="Your draft will be lost."
        confirmLabel="Discard"
        danger
        onConfirm={() => {
          setConfirmDiscard(false);
          onClose();
        }}
        onCancel={() => setConfirmDiscard(false)}
      />
    </div>
  );
}
