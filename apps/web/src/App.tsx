import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FOLDERS, type Folder } from '@emailbucket/core/api';
import { useAccounts, useCounts, useInvalidateMail, useSetup } from './api/hooks';
import { api } from './api/client';
import { mailPath, navigate, parseRoute, usePath } from './lib/router';
import { useTheme } from './lib/theme';
import { isDialogOpen, isTypingTarget } from './lib/keys';
import { Sidebar } from './components/Sidebar';
import { MailView } from './components/MailView';
import { Compose, type ComposeMode } from './components/Compose';
import { NoAccounts } from './components/EmptyState';
import { ShortcutsDialog } from './components/ShortcutsDialog';
import { useToast } from './components/Toast';
import { SettingsView } from './settings/SettingsView';
import { SetupScreen } from './settings/SetupScreen';
import { useSignOut } from './auth/AuthGate';
import styles from './App.module.css';

export function App() {
  const path = usePath();
  const route = parseRoute(path);
  const setup = useSetup();
  const accounts = useAccounts();
  const counts = useCounts();
  const [theme, setTheme] = useTheme();
  const [compose, setCompose] = useState<ComposeMode | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const toast = useToast();
  const qc = useQueryClient();
  const invalidateMail = useInvalidateMail();
  const accountList = accounts.data ?? [];

  const signOut = useSignOut();
  const loadDemo = useMutation({
    mutationFn: () => api.post<{ added: number }>('/demo'),
    onSuccess: () => invalidateMail(),
    onError: (err) => toast(err.message, 'error'),
  });

  // Normalize the URL: "/" → All mail, unknown account/folder → All mail.
  useEffect(() => {
    if (path === '/' || path === '') navigate(mailPath('all', 'inbox'), { replace: true });
  }, [path]);
  useEffect(() => {
    if (route.view !== 'mail' || !accounts.data) return;
    const badScope = route.scope !== 'all' && !accounts.data.some((a) => a.id === route.scope);
    const badFolder = !(FOLDERS as readonly string[]).includes(route.folder);
    if (badScope || badFolder) navigate(mailPath('all', 'inbox'), { replace: true });
  }, [route, accounts.data]);

  // OAuth popups report back via postMessage / BroadcastChannel.
  useEffect(() => {
    const handle = (data: unknown) => {
      const d = data as { type?: string; ok?: boolean; message?: string };
      if (d?.type !== 'emailbucket:oauth') return;
      toast(
        d.message ?? (d.ok ? 'Account connected' : 'Could not connect account'),
        d.ok ? 'info' : 'error',
      );
      void qc.invalidateQueries({ queryKey: ['accounts'] });
      invalidateMail();
    };
    const onMessage = (e: MessageEvent) => {
      if (
        e.origin === window.location.origin ||
        e.origin.startsWith('http://localhost') ||
        e.origin.startsWith('http://127.0.0.1')
      ) {
        handle(e.data);
      }
    };
    window.addEventListener('message', onMessage);
    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel('emailbucket');
      channel.onmessage = (e) => handle(e.data);
    } catch {
      // BroadcastChannel unsupported; postMessage still works.
    }
    return () => {
      window.removeEventListener('message', onMessage);
      channel?.close();
    };
  }, [qc, toast, invalidateMail]);

  // Global shortcuts: c = compose, ? = help.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        compose ||
        isTypingTarget(e.target) ||
        isDialogOpen()
      )
        return;
      if (e.key === 'c' && accountList.length) {
        e.preventDefault();
        setCompose({
          kind: 'new',
          ...(route.view === 'mail' && route.scope !== 'all' ? { accountId: route.scope } : {}),
        });
      } else if (e.key === '?') {
        e.preventDefault();
        setShortcutsOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [compose, accountList.length, route]);

  if (setup.data?.firstRun) return <SetupScreen info={setup.data} />;

  const openCompose = () =>
    setCompose({
      kind: 'new',
      ...(route.view === 'mail' && route.scope !== 'all' ? { accountId: route.scope } : {}),
    });

  let content;
  if (route.view === 'settings') {
    content = <SettingsView section={route.section} />;
  } else if (accounts.isSuccess && accountList.length === 0) {
    content = <NoAccounts onLoadDemo={() => loadDemo.mutate()} loadingDemo={loadDemo.isPending} />;
  } else {
    content = (
      <MailView
        scope={route.scope}
        folder={route.folder as Folder}
        messageId={route.messageId}
        accounts={accountList}
        keyboardEnabled={!compose && !shortcutsOpen}
        onReply={(messageId) => setCompose({ kind: 'reply', messageId })}
      />
    );
  }

  return (
    <div className={styles.app}>
      <Sidebar
        route={route}
        accounts={accountList}
        counts={counts.data}
        onCompose={openCompose}
        theme={theme}
        onTheme={setTheme}
        onShortcuts={() => setShortcutsOpen(true)}
        onSignOut={() => signOut.mutate()}
      />
      <main className={styles.main}>{content}</main>
      {compose && (
        <Compose
          key={compose.kind === 'reply' ? compose.messageId : 'new'}
          mode={compose}
          accounts={accountList}
          onClose={() => setCompose(null)}
        />
      )}
      <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    </div>
  );
}
