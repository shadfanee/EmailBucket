import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AccountDto, Folder, MessageAction } from '@emailbucket/core/api';
import { useMessage, useMessageAction, useMessages } from '../api/hooks';
import { FOLDER_LABELS } from '../lib/format';
import { mailPath, navigate } from '../lib/router';
import { isTypingTarget } from '../lib/keys';
import { Icon } from './Icon';
import { MessageList } from './MessageList';
import { ReadingPane } from './ReadingPane';
import { useToast } from './Toast';
import styles from './MailView.module.css';

interface Props {
  scope: string;
  folder: Folder;
  messageId: string | null;
  accounts: AccountDto[];
  keyboardEnabled: boolean;
  onReply: (messageId: string) => void;
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function MailView({ scope, folder, messageId, accounts, keyboardEnabled, onReply }: Props) {
  const [search, setSearch] = useState('');
  const q = useDebounced(search.trim(), 250);
  const list = useMessages(scope, folder, q);
  const items = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);
  const message = useMessage(messageId);
  const action = useMessageAction();
  const toast = useToast();
  const [focusIndex, setFocusIndex] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const accountMap = useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);

  useEffect(() => {
    setFocusIndex(0);
    setSearch('');
  }, [scope, folder]);

  // Keep the keyboard cursor on the open message when it's in the list.
  useEffect(() => {
    if (!messageId) return;
    const idx = items.findIndex((m) => m.id === messageId);
    if (idx >= 0) setFocusIndex(idx);
  }, [messageId, items]);

  const runAction = useCallback(
    (ids: string[], act: MessageAction) => {
      action.mutate(
        { ids, action: act },
        {
          onSuccess: (res) => {
            if (res.errors.length) toast(res.errors[0] ?? 'Action failed', 'error');
            else if (act === 'archive') toast('Archived');
            else if (act === 'trash') toast('Moved to trash');
          },
          onError: (err) => toast(err.message, 'error'),
        },
      );
    },
    [action, toast],
  );

  const open = useCallback(
    (index: number) => {
      const m = items[index];
      if (!m) return;
      setFocusIndex(index);
      navigate(mailPath(scope, folder, m.id));
      if (!m.isRead) runAction([m.id], 'read');
    },
    [items, scope, folder, runAction],
  );

  /** Archive/trash the open (or focused) message and advance to the next one. */
  const removeCurrent = useCallback(
    (act: 'archive' | 'trash') => {
      const id = messageId ?? items[focusIndex]?.id;
      if (!id) return;
      const idx = items.findIndex((m) => m.id === id);
      runAction([id], act);
      const next = items[idx + 1] ?? items[idx - 1];
      if (messageId && next) {
        navigate(mailPath(scope, folder, next.id), { replace: true });
        if (!next.isRead) runAction([next.id], 'read');
      } else if (messageId) {
        navigate(mailPath(scope, folder), { replace: true });
      }
    },
    [messageId, items, focusIndex, runAction, scope, folder],
  );

  const toggleRead = useCallback(() => {
    const id = messageId ?? items[focusIndex]?.id;
    const current = message.data?.id === id ? message.data : items.find((m) => m.id === id);
    if (!id || !current) return;
    runAction([id], current.isRead ? 'unread' : 'read');
  }, [messageId, items, focusIndex, message.data, runAction]);

  useEffect(() => {
    if (!keyboardEnabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingTarget(e.target)) {
        if (e.key === 'Escape' && e.target === searchRef.current) {
          searchRef.current?.blur();
          listRef.current?.focus();
        }
        return;
      }
      switch (e.key) {
        case 'j':
        case 'ArrowDown':
          e.preventDefault();
          setFocusIndex((i) => Math.min(i + 1, Math.max(items.length - 1, 0)));
          break;
        case 'k':
        case 'ArrowUp':
          e.preventDefault();
          setFocusIndex((i) => Math.max(i - 1, 0));
          break;
        case 'Enter':
        case 'o':
          e.preventDefault();
          open(focusIndex);
          break;
        case '/':
          e.preventDefault();
          searchRef.current?.focus();
          searchRef.current?.select();
          break;
        case 'e':
          e.preventDefault();
          removeCurrent('archive');
          break;
        case '#':
          e.preventDefault();
          removeCurrent('trash');
          break;
        case 'u':
          e.preventDefault();
          toggleRead();
          break;
        case 'r':
          if (messageId) {
            e.preventDefault();
            onReply(messageId);
          }
          break;
        case 'Escape':
          if (messageId) navigate(mailPath(scope, folder));
          break;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    keyboardEnabled,
    items.length,
    focusIndex,
    open,
    removeCurrent,
    toggleRead,
    messageId,
    onReply,
    scope,
    folder,
  ]);

  const scopeName =
    scope === 'all' ? 'All mail' : (accountMap.get(scope)?.displayName ?? 'Account');
  const unreadInView = items.filter((m) => !m.isRead).length;

  return (
    <div className={styles.view}>
      <section className={styles.listPane} aria-label="Message list">
        <header className={styles.listHeader}>
          <div className={styles.titleRow}>
            <h1 className={styles.title}>
              {FOLDER_LABELS[folder]}
              <span className={styles.scope}>{scopeName}</span>
            </h1>
            {folder === 'inbox' && unreadInView > 0 && (
              <span className="faint">{unreadInView} unread</span>
            )}
          </div>
          <label className={styles.search}>
            <Icon name="search" size={14} />
            <span className="visually-hidden">Search</span>
            <input
              ref={searchRef}
              type="search"
              placeholder="Search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === 'ArrowDown') {
                  e.preventDefault();
                  e.currentTarget.blur();
                  listRef.current?.focus();
                }
              }}
            />
            <span className="kbd">/</span>
          </label>
        </header>
        {!list.isLoading && items.length === 0 ? (
          <div className={styles.emptyList}>
            <p>{q ? `No results for “${q}”` : `No messages in ${FOLDER_LABELS[folder]}`}</p>
            {list.isError && <p className="faint">{list.error.message}</p>}
          </div>
        ) : (
          <MessageList
            ref={listRef}
            items={items}
            accounts={accountMap}
            showAccount={scope === 'all'}
            isSentFolder={folder === 'sent'}
            selectedId={messageId}
            focusIndex={focusIndex}
            loading={list.isLoading}
            hasMore={Boolean(list.hasNextPage)}
            loadingMore={list.isFetchingNextPage}
            onOpen={open}
            onLoadMore={() => void list.fetchNextPage()}
          />
        )}
      </section>
      <ReadingPane
        message={message.data}
        loading={Boolean(messageId) && message.isLoading}
        account={message.data ? accountMap.get(message.data.accountId) : undefined}
        onReply={() => messageId && onReply(messageId)}
        onArchive={() => removeCurrent('archive')}
        onTrash={() => removeCurrent('trash')}
        onToggleRead={toggleRead}
        onClose={() => navigate(mailPath(scope, folder))}
      />
    </div>
  );
}
