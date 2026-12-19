import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { McpInfoDto, McpTokenDto } from '@emailbucket/core/api';
import { api } from '../api/client';
import { keys, useAudit, useMcpInfo, useMcpTokens, useSettings } from '../api/hooks';
import { formatListDate, formatRelative } from '../lib/format';
import { useToast } from '../components/Toast';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { useUpdateSettings } from './SyncSection';
import { CodeBlock, CopyField, SectionHead, Switch } from './ui';
import styles from './Settings.module.css';

type Mode = 'docker' | 'local';

function snippets(info: McpInfoDto, mode: Mode, token: string) {
  const root = info.repoRoot ?? '/path/to/EmailBucket';
  const stdioCommand =
    mode === 'docker'
      ? { command: 'docker', args: ['exec', '-i', 'emailbucket-mcp-1', 'node', 'mcp/stdio.js'] }
      : { command: `${root}/node_modules/.bin/tsx`, args: [`${root}/apps/mcp/src/stdio.ts`] };
  return {
    claudeCodeHttp: `claude mcp add --transport http emailbucket ${info.httpUrl} \\\n  --header "Authorization: Bearer ${token}"`,
    claudeCodeStdio: `claude mcp add emailbucket -- ${[stdioCommand.command, ...stdioCommand.args].join(' ')}`,
    desktopStdio: JSON.stringify({ mcpServers: { emailbucket: stdioCommand } }, null, 2),
    desktopHttp: JSON.stringify(
      {
        mcpServers: {
          emailbucket: {
            command: 'npx',
            args: [
              '-y',
              'mcp-remote',
              info.httpUrl,
              '--header',
              'Authorization:${EMAILBUCKET_AUTH}',
            ],
            env: { EMAILBUCKET_AUTH: `Bearer ${token}` },
          },
        },
      },
      null,
      2,
    ),
  };
}

export function McpSection() {
  const info = useMcpInfo();
  const tokens = useMcpTokens();
  const settings = useSettings();
  const audit = useAudit();
  const update = useUpdateSettings();
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState('');
  const [created, setCreated] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<McpTokenDto | null>(null);
  const [mode, setMode] = useState<Mode | null>(null);
  const effectiveMode: Mode = mode ?? (info.data?.runningInDocker ? 'docker' : 'local');

  const create = useMutation({
    mutationFn: () =>
      api.post<{ token: string; info: McpTokenDto }>('/mcp/tokens', { name: name || 'MCP client' }),
    onSuccess: (res) => {
      setCreated(res.token);
      setName('');
      void qc.invalidateQueries({ queryKey: keys.mcpTokens });
    },
    onError: (err) => toast(err.message, 'error'),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.del(`/mcp/tokens/${id}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: keys.mcpTokens }),
  });

  const activeTokens = (tokens.data ?? []).filter((t) => !t.revokedAt);
  const snip = info.data ? snippets(info.data, effectiveMode, created ?? '<YOUR_TOKEN>') : null;

  return (
    <>
      <SectionHead
        title="MCP server"
        description="Let AI agents such as Claude read your synced mail and, if you allow it, send email. Reads come from the local store, so they're fast and work offline."
      />

      <div className={styles.group}>
        <div className={styles.groupBody}>
          <div className={styles.toggleRow}>
            <Switch
              checked={settings.data?.mcpSendEnabled ?? false}
              onChange={(v) => update.mutate({ mcpSendEnabled: v })}
              label="Allow agents to send email"
            />
            <div>
              <div className="field-label">Allow agents to send email</div>
              <div className="field-help">
                When off, the <code>send_email</code> tool refuses every request. Every send is
                recorded in the send log below.
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className={styles.group}>
        <header className={styles.groupHead}>
          <h3 className={styles.groupTitle}>Access tokens</h3>
          <span className="faint" style={{ fontSize: 'var(--fs-sm)' }}>
            For the HTTP endpoint
          </span>
        </header>
        <div className={styles.groupBody}>
          <form
            className={styles.copyRow}
            onSubmit={(e) => {
              e.preventDefault();
              create.mutate();
            }}
          >
            <input
              className="input"
              placeholder="Token name, e.g. Claude Desktop"
              value={name}
              maxLength={64}
              onChange={(e) => setName(e.target.value)}
            />
            <button className="btn btn-primary" type="submit" disabled={create.isPending}>
              Generate token
            </button>
          </form>
          {created && (
            <div className="field">
              <span className="field-label">New token: copy it now, it won't be shown again</span>
              <CopyField value={created} label="new MCP token" />
            </div>
          )}
        </div>
        {activeTokens.length > 0 && (
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Name</th>
                <th>Token</th>
                <th>Created</th>
                <th>Last used</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {activeTokens.map((t) => (
                <tr key={t.id}>
                  <td>{t.name}</td>
                  <td>
                    <code>{t.prefix}…</code>
                  </td>
                  <td>{formatListDate(t.createdAt)}</td>
                  <td>{formatRelative(t.lastUsedAt)}</td>
                  <td style={{ textAlign: 'right' }}>
                    <button
                      className="btn btn-sm btn-ghost btn-danger"
                      onClick={() => setRevoking(t)}
                    >
                      Revoke
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {info.data && snip && (
        <div className={styles.group}>
          <header className={styles.groupHead}>
            <h3 className={styles.groupTitle}>Connect a client</h3>
            <div className={styles.tabs} role="tablist" aria-label="How EmailBucket runs">
              {(['docker', 'local'] as const).map((m) => (
                <button
                  key={m}
                  role="tab"
                  aria-selected={effectiveMode === m}
                  className={`${styles.tab} ${effectiveMode === m ? styles.tabActive : ''}`}
                  onClick={() => setMode(m)}
                >
                  {m === 'docker' ? 'Docker' : 'Local (npm)'}
                </button>
              ))}
            </div>
          </header>
          <div className={styles.groupBody}>
            <div className="field">
              <span className="field-label">HTTP endpoint</span>
              <CopyField value={info.data.httpUrl} label="MCP endpoint URL" />
            </div>
            <div className="field">
              <span className="field-label">Claude Code · HTTP</span>
              <CodeBlock code={snip.claudeCodeHttp} label="Claude Code HTTP command" />
            </div>
            <div className="field">
              <span className="field-label">Claude Code · stdio</span>
              <CodeBlock code={snip.claudeCodeStdio} label="Claude Code stdio command" />
              <span className="field-help">stdio runs locally and needs no token.</span>
            </div>
            <div className="field">
              <span className="field-label">
                Claude Desktop · stdio (claude_desktop_config.json)
              </span>
              <CodeBlock code={snip.desktopStdio} label="Claude Desktop stdio config" />
            </div>
            <div className="field">
              <span className="field-label">Claude Desktop · HTTP via mcp-remote</span>
              <CodeBlock code={snip.desktopHttp} label="Claude Desktop HTTP config" />
            </div>
            {effectiveMode === 'local' && !info.data.repoRoot && (
              <p className="field-help">
                Replace /path/to/EmailBucket with the folder you cloned the repository into.
              </p>
            )}
          </div>
        </div>
      )}

      <div className={styles.group}>
        <header className={styles.groupHead}>
          <h3 className={styles.groupTitle}>Send log</h3>
          <span className="faint" style={{ fontSize: 'var(--fs-sm)' }}>
            Every message sent from EmailBucket
          </span>
        </header>
        {(audit.data ?? []).length === 0 ? (
          <div className={styles.emptyRow}>Nothing sent yet.</div>
        ) : (
          <table className={styles.table}>
            <thead>
              <tr>
                <th>When</th>
                <th>From</th>
                <th>To</th>
                <th>Subject</th>
                <th>Source</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {(audit.data ?? []).slice(0, 50).map((e) => (
                <tr key={e.id}>
                  <td style={{ whiteSpace: 'nowrap' }}>{formatListDate(e.createdAt)}</td>
                  <td>{e.accountEmail}</td>
                  <td>{[...e.recipients.to, ...e.recipients.cc].join(', ')}</td>
                  <td>{e.subject}</td>
                  <td>{e.source === 'mcp' ? 'MCP' : 'App'}</td>
                  <td>
                    {e.status === 'sent' ? (
                      <span className="badge badge-ok">Sent</span>
                    ) : (
                      <span className="badge badge-error" title={e.error ?? undefined}>
                        Failed
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(revoking)}
        title={`Revoke “${revoking?.name ?? ''}”?`}
        message="Clients using this token will lose access immediately."
        confirmLabel="Revoke token"
        danger
        onConfirm={() => {
          if (revoking) revoke.mutate(revoking.id);
          setRevoking(null);
        }}
        onCancel={() => setRevoking(null)}
      />
    </>
  );
}
