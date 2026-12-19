import type { AccountDto, MessageDetailDto } from '@emailbucket/core/api';
import { displayName, formatAddressList, formatBytes, formatLongDate } from '../lib/format';
import { EmailFrame, PlainTextBody } from './EmailFrame';
import { Icon } from './Icon';
import styles from './ReadingPane.module.css';

interface Props {
  message: MessageDetailDto | undefined;
  loading: boolean;
  account: AccountDto | undefined;
  onReply: () => void;
  onArchive: () => void;
  onTrash: () => void;
  onToggleRead: () => void;
  onClose: () => void;
}

export function ReadingPane({
  message,
  loading,
  account,
  onReply,
  onArchive,
  onTrash,
  onToggleRead,
  onClose,
}: Props) {
  if (loading) {
    return (
      <section className={styles.pane} aria-busy="true">
        <div className={styles.toolbar} />
        <div className={styles.content}>
          <div className={styles.skeletonTitle} />
          <div className={styles.skeletonLine} />
        </div>
      </section>
    );
  }
  if (!message) {
    return (
      <section className={`${styles.pane} ${styles.empty}`}>
        <p className="faint">No message selected</p>
        <p className={styles.hint}>
          <span className="kbd">j</span> <span className="kbd">k</span> to move,{' '}
          <span className="kbd">Enter</span> to open
        </p>
      </section>
    );
  }

  return (
    <section className={styles.pane} aria-label="Message">
      <div className={styles.toolbar} role="toolbar" aria-label="Message actions">
        <button className="btn btn-ghost btn-sm" onClick={onReply} title="Reply (r)">
          <Icon name="reply" /> Reply
        </button>
        <button
          className="btn btn-ghost btn-sm"
          onClick={onArchive}
          disabled={message.folder === 'archive'}
          title="Archive (e)"
        >
          <Icon name="archive" /> Archive
        </button>
        <button
          className="btn btn-ghost btn-sm"
          onClick={onTrash}
          disabled={message.folder === 'trash'}
          title="Move to trash (#)"
        >
          <Icon name="trash" /> Trash
        </button>
        <button className="btn btn-ghost btn-sm" onClick={onToggleRead} title="Toggle read (u)">
          <Icon name={message.isRead ? 'mail' : 'mailOpen'} />{' '}
          {message.isRead ? 'Mark unread' : 'Mark read'}
        </button>
        <span className={styles.spacer} />
        <button
          className="btn btn-ghost btn-icon btn-sm"
          onClick={onClose}
          aria-label="Close message"
          title="Close (Esc)"
        >
          <Icon name="x" />
        </button>
      </div>

      <div className={styles.content}>
        <header className={styles.header}>
          <h1 className={styles.subject}>{message.subject || '(no subject)'}</h1>
          <div className={styles.meta}>
            <div className={styles.fromRow}>
              <span className={styles.fromName}>{displayName(message.from)}</span>
              {message.from?.name && <span className="faint">{message.from.address}</span>}
              <time className={styles.date} dateTime={message.receivedAt}>
                {formatLongDate(message.receivedAt)}
              </time>
            </div>
            {message.to.length > 0 && (
              <div className={styles.recipients}>
                <span className="faint">To</span> {formatAddressList(message.to)}
              </div>
            )}
            {message.cc.length > 0 && (
              <div className={styles.recipients}>
                <span className="faint">Cc</span> {formatAddressList(message.cc)}
              </div>
            )}
            {account && (
              <div className={styles.accountTag}>
                <span className="dot" style={{ background: account.color }} />
                {account.displayName}
                <span className="faint">· {account.email}</span>
              </div>
            )}
          </div>
        </header>

        {message.bodyHtml ? (
          <EmailFrame html={message.bodyHtml} />
        ) : (
          <PlainTextBody text={message.bodyText ?? message.snippet} />
        )}

        {message.attachments.length > 0 && (
          <ul className={styles.attachments} aria-label="Attachments">
            {message.attachments.map((a) => (
              <li key={a.id}>
                <a
                  className={styles.attachment}
                  href={`/api/messages/${message.id}/attachments/${encodeURIComponent(a.id)}`}
                  download
                >
                  <Icon name="paperclip" size={14} />
                  <span className={styles.attName}>{a.filename}</span>
                  <span className="faint">{formatBytes(a.size)}</span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
