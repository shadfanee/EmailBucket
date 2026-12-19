import { forwardRef, useEffect, useRef } from 'react';
import type { AccountDto, MessageSummaryDto } from '@emailbucket/core/api';
import { displayName, formatListDate } from '../lib/format';
import { Icon } from './Icon';
import styles from './MessageList.module.css';

interface Props {
  items: MessageSummaryDto[];
  accounts: Map<string, AccountDto>;
  showAccount: boolean;
  isSentFolder: boolean;
  selectedId: string | null;
  focusIndex: number;
  loading: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  onOpen: (index: number) => void;
  onLoadMore: () => void;
}

export function MessageListSkeleton() {
  return (
    <div className={styles.list} aria-busy="true" aria-label="Loading messages">
      {Array.from({ length: 9 }, (_, i) => (
        <div key={i} className={styles.skeletonRow}>
          <div className={styles.bar} style={{ width: `${38 + ((i * 17) % 30)}%` }} />
          <div className={styles.bar} style={{ width: `${55 + ((i * 23) % 35)}%` }} />
          <div
            className={`${styles.bar} ${styles.barFaint}`}
            style={{ width: `${70 + ((i * 13) % 25)}%` }}
          />
        </div>
      ))}
    </div>
  );
}

export const MessageList = forwardRef<HTMLDivElement, Props>(function MessageList(
  {
    items,
    accounts,
    showAccount,
    isSentFolder,
    selectedId,
    focusIndex,
    loading,
    hasMore,
    loadingMore,
    onOpen,
    onLoadMore,
  },
  ref,
) {
  const sentinel = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<(HTMLDivElement | null)[]>([]);

  useEffect(() => {
    rowRefs.current[focusIndex]?.scrollIntoView({ block: 'nearest' });
  }, [focusIndex]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasMore) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) onLoadMore();
    });
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, onLoadMore]);

  if (loading) return <MessageListSkeleton />;

  return (
    <div
      ref={ref}
      className={styles.list}
      role="listbox"
      aria-label="Messages"
      tabIndex={0}
      aria-activedescendant={items[focusIndex] ? `msg-${items[focusIndex].id}` : undefined}
    >
      {items.map((m, i) => {
        const account = accounts.get(m.accountId);
        const person = isSentFolder
          ? `To: ${m.to.map((t) => displayName(t)).join(', ') || '(no recipients)'}`
          : displayName(m.from);
        const classes = [
          styles.row,
          m.isRead ? '' : styles.unread,
          m.id === selectedId ? styles.selected : '',
          i === focusIndex ? styles.focused : '',
        ].join(' ');
        return (
          <div
            key={m.id}
            id={`msg-${m.id}`}
            ref={(el) => {
              rowRefs.current[i] = el;
            }}
            role="option"
            aria-selected={m.id === selectedId}
            className={classes}
            onClick={() => onOpen(i)}
          >
            <span className={styles.unreadDot} aria-label={m.isRead ? undefined : 'Unread'} />
            <div className={styles.line1}>
              <span className={styles.sender}>{person}</span>
              {m.hasAttachments && <Icon name="paperclip" size={13} className={styles.clip} />}
              {showAccount && account && (
                <span
                  className="dot"
                  style={{ background: account.color, width: 6, height: 6 }}
                  title={account.displayName}
                />
              )}
              <time className={styles.time} dateTime={m.receivedAt}>
                {formatListDate(m.receivedAt)}
              </time>
            </div>
            <div className={styles.subject}>{m.subject || '(no subject)'}</div>
            <div className={styles.snippet}>{m.snippet}</div>
          </div>
        );
      })}
      {hasMore && (
        <div ref={sentinel} className={styles.more}>
          {loadingMore ? <span className="spinner" /> : null}
        </div>
      )}
    </div>
  );
});
