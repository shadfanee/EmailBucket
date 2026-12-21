import {
  authorizedRequest,
  buildMimeMessage,
  CursorExpiredError,
  fetchWithRetry,
  mapLimit,
  ProviderAuthError,
  ProviderError,
  readJson,
  toProviderError,
  type DeletedRef,
  type EmailProvider,
  type NormalizedMessage,
  type OAuthTokens,
  type ProviderContext,
  type ProviderSession,
  type SyncPage,
} from '@emailbucket/core';
import type {
  GmailHistoryResponse,
  GmailLabel,
  GmailListResponse,
  GmailMessage,
  GoogleTokenResponse,
} from './api-types.js';
import { decodeBase64Url, EXCLUDED_LABELS, findPart, normalizeGmailMessage } from './normalize.js';

export { normalizeGmailMessage, folderFromLabels, walkParts } from './normalize.js';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const SCOPE = 'https://www.googleapis.com/auth/gmail.modify';
const PAGE_SIZE = 100;
const FETCH_CONCURRENCY = 8;

const REAUTH_HINT =
  'If your Google Cloud app is in "Testing" mode, Google expires refresh tokens after 7 days. Publish the app (set it to "In production") to stop this.';

/** Advice for the sign-in errors people run into while setting up. */
export function oauthErrorHint(message: string): string | undefined {
  if (/redirect_uri_mismatch/i.test(message))
    return "The redirect URI registered with Google doesn't match. Copy it again from Settings → Providers → Gmail into the OAuth client's Authorized redirect URIs.";
  if (/invalid_client|unauthorized_client/i.test(message))
    return "Google didn't accept the client ID or secret. Copy both again from the OAuth client in Google Cloud.";
  if (/access_denied/i.test(message))
    return 'Sign-in was cancelled or blocked. If Google said the app is in testing, publish it (Google Auth Platform → Audience → Publish app). Work or school accounts may only allow apps their admin approved.';
  if (/admin_policy_enforced|org_internal/i.test(message))
    return "This organisation's Google admin doesn't allow EmailBucket. Ask them to allow it, or use an app password if they permit those.";
  return undefined;
}

// Monochrome envelope mark (not Google's logo).
const ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M3 6.5v11A1.5 1.5 0 0 0 4.5 19H7v-8l5 4 5-4v8h2.5a1.5 1.5 0 0 0 1.5-1.5v-11L12 13z"/></svg>';

type Cursor =
  | { v: 1; phase: 'initial'; historyId: string; pageToken: string; since: number }
  | { v: 1; phase: 'incremental'; historyId: string; pageToken?: string };

function encodeCursor(c: Cursor): string {
  return JSON.stringify(c);
}

function decodeCursor(raw: string): Cursor {
  try {
    const c = JSON.parse(raw) as Cursor;
    if (c.v === 1 && c.historyId) return c;
  } catch {
    // fall through
  }
  throw new CursorExpiredError('Unrecognized Gmail sync cursor');
}

async function tokenRequest(
  ctx: ProviderContext,
  params: Record<string, string>,
): Promise<GoogleTokenResponse> {
  const response = await fetchWithRetry(ctx.fetch, TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: ctx.credentials.clientId ?? '',
      client_secret: ctx.credentials.clientSecret ?? '',
      ...params,
    }).toString(),
  });
  if (!response.ok) {
    const err = await toProviderError(response, 'Google token request');
    // invalid_grant: refresh token expired or revoked (or 7-day Testing-mode expiry).
    if (response.status === 400 && /invalid_grant|expired|revoked/i.test(err.message)) {
      throw new ProviderAuthError(err.message, REAUTH_HINT);
    }
    if (response.status === 401 && /invalid_client/i.test(err.message)) {
      throw new ProviderError(
        `${err.message}. Check the Client ID and secret in Settings → Providers.`,
        401,
      );
    }
    throw err;
  }
  return readJson<GoogleTokenResponse>(response);
}

function toTokens(res: GoogleTokenResponse): OAuthTokens {
  return {
    accessToken: res.access_token,
    ...(res.refresh_token ? { refreshToken: res.refresh_token } : {}),
    expiresAt: new Date(Date.now() + (res.expires_in ?? 3600) * 1000),
  };
}

async function api<T>(
  session: ProviderSession,
  path: string,
  context: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  const response = await authorizedRequest(session, `${API}${path}`, { ...init, context });
  if (response.status === 204) return undefined as T;
  return readJson<T>(response);
}

async function labelNames(session: ProviderSession): Promise<Map<string, string>> {
  const res = await api<{ labels?: GmailLabel[] }>(session, '/labels', 'Gmail list labels');
  return new Map((res.labels ?? []).filter((l) => l.type === 'user').map((l) => [l.id, l.name]));
}

/** Fetches full messages; 404s (deleted meanwhile) are reported separately. */
async function fetchMessages(
  session: ProviderSession,
  ids: string[],
  labels: Map<string, string>,
): Promise<{ messages: NormalizedMessage[]; missing: string[] }> {
  const messages: NormalizedMessage[] = [];
  const missing: string[] = [];
  await mapLimit(ids, FETCH_CONCURRENCY, async (id) => {
    const response = await authorizedRequest(
      session,
      `${API}/messages/${encodeURIComponent(id)}?format=full`,
      {
        context: 'Gmail get message',
        allowStatus: [404],
      },
    );
    if (response.status === 404) {
      missing.push(id);
      return;
    }
    const raw = await readJson<GmailMessage>(response);
    if (raw.labelIds?.some((l) => EXCLUDED_LABELS.includes(l))) {
      missing.push(id);
      return;
    }
    messages.push(normalizeGmailMessage(raw, labels));
  });
  return { messages, missing };
}

async function modify(
  session: ProviderSession,
  ids: string[],
  add: string[],
  remove: string[],
): Promise<void> {
  for (let i = 0; i < ids.length; i += 1000) {
    await api(session, '/messages/batchModify', 'Gmail modify messages', {
      method: 'POST',
      body: { ids: ids.slice(i, i + 1000), addLabelIds: add, removeLabelIds: remove },
    });
  }
}

export const gmailProvider = {
  id: 'gmail',
  displayName: 'Gmail',
  icon: ICON,
  authType: 'oauth2',
  description:
    'Gmail and Google Workspace accounts sign in through your own Google Cloud app. You set it up once with any Google account; then every Gmail account just signs in.',
  setupUrl: 'https://console.cloud.google.com/apis/credentials',
  reauthHint: REAUTH_HINT,
  detect: {
    domains: [/^(gmail|googlemail)\.com$/],
    // Google Workspace on a custom domain.
    mx: [/(^|\.)google\.com$/, /(^|\.)googlemail\.com$/],
    imapPasswords: true,
  },
  setupSteps: [
    {
      title: 'Create a Google Cloud project',
      text: 'Sign in with any one of your Google accounts; it only owns the setup. Name the project **EmailBucket** and click **Create**.',
      link: { label: 'Open "New project"', url: 'https://console.cloud.google.com/projectcreate' },
    },
    {
      title: 'Turn on the Gmail API',
      text: 'Check that the new project is selected at the top of the page, then click **Enable**.',
      link: {
        label: 'Open the Gmail API',
        url: 'https://console.cloud.google.com/apis/library/gmail.googleapis.com',
      },
    },
    {
      title: 'Describe the app',
      text: 'Click **Get started**. App name: **EmailBucket**, support email: yours. Audience: **External**. Contact email: yours. Agree to the policy and click **Create**.',
      link: {
        label: 'Open Google Auth Platform',
        url: 'https://console.cloud.google.com/auth/overview',
      },
    },
    {
      title: 'Allow Gmail access',
      text: 'Click **Add or remove scopes**, paste the scope below into **Manually add scopes**, click **Add to table**, then **Update** and **Save**.',
      link: { label: 'Open Data access', url: 'https://console.cloud.google.com/auth/scopes' },
      copy: [{ label: 'Scope', value: SCOPE }],
    },
    {
      title: 'Let all your accounts in',
      text: "Under **Publishing status**, click **Publish app** and confirm. Then any of your Google accounts can sign in and stays signed in (in Testing, Google signs you out after 7 days and only allows listed test users). Nothing is listed publicly: it's your private app.",
      link: { label: 'Open Audience', url: 'https://console.cloud.google.com/auth/audience' },
    },
    {
      title: 'Create the sign-in client',
      text: 'Application type: **Web application**. Under **Authorized redirect URIs**, click **Add URI** and paste the address below. Click **Create**, then copy the **Client ID** and **Client secret** into the fields below.',
      link: {
        label: 'Open "Create OAuth client"',
        url: 'https://console.cloud.google.com/auth/clients/create',
      },
      copy: [{ label: 'Redirect URI', value: '{redirectUri}' }],
    },
  ],
  signInNote:
    "Google will say it hasn't verified the app. That's expected for your own private setup: click **Advanced**, then **Go to EmailBucket (unsafe)**, and allow access.",
  oauthErrorHint,
  credentialFields: [
    {
      key: 'clientId',
      label: 'Client ID',
      type: 'text',
      required: true,
      secret: false,
      placeholder: '1234567890-abc.apps.googleusercontent.com',
    },
    {
      key: 'clientSecret',
      label: 'Client secret',
      type: 'secret',
      required: true,
      secret: true,
      placeholder: 'GOCSPX-…',
    },
  ],

  getAuthUrl(ctx, { state, codeChallenge, loginHint }) {
    const params = new URLSearchParams({
      client_id: ctx.credentials.clientId ?? '',
      redirect_uri: ctx.redirectUri,
      response_type: 'code',
      scope: SCOPE,
      access_type: 'offline',
      // Always show consent so Google returns a refresh token.
      prompt: 'consent',
      include_granted_scopes: 'true',
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });
    if (loginHint) params.set('login_hint', loginHint);
    return `${AUTH_URL}?${params.toString()}`;
  },

  async handleCallback(ctx, { code, codeVerifier }) {
    const res = await tokenRequest(ctx, {
      grant_type: 'authorization_code',
      code,
      code_verifier: codeVerifier,
      redirect_uri: ctx.redirectUri,
    });
    if (res.scope && !res.scope.split(' ').includes(SCOPE)) {
      throw new ProviderError(
        'Gmail access was not granted. Sign in again and tick the box that allows EmailBucket to read, compose and send email.',
      );
    }
    const tokens = toTokens(res);
    const session: ProviderSession = {
      ctx,
      accountEmail: '',
      getAccessToken: async () => tokens.accessToken,
    };
    const profile = await api<{ emailAddress: string }>(session, '/profile', 'Gmail profile');
    return { tokens, profile: { email: profile.emailAddress } };
  },

  async refreshAccessToken(ctx, refreshToken) {
    return toTokens(
      await tokenRequest(ctx, { grant_type: 'refresh_token', refresh_token: refreshToken }),
    );
  },

  async initialSync(session, { since, resumeCursor }): Promise<SyncPage> {
    let historyId: string;
    let pageToken: string | undefined;
    let sinceMs = since.getTime();
    if (resumeCursor) {
      const c = decodeCursor(resumeCursor);
      if (c.phase !== 'initial') throw new CursorExpiredError();
      historyId = c.historyId;
      pageToken = c.pageToken;
      sinceMs = c.since;
    } else {
      // Record the history id first so changes during the initial sync are picked up afterwards.
      historyId = (await api<{ historyId: string }>(session, '/profile', 'Gmail profile'))
        .historyId;
    }
    const params = new URLSearchParams({
      maxResults: String(PAGE_SIZE),
      q: `after:${Math.floor(sinceMs / 1000)} -in:spam -in:chats -in:drafts`,
      includeSpamTrash: 'true',
    });
    if (pageToken) params.set('pageToken', pageToken);
    const list = await api<GmailListResponse>(
      session,
      `/messages?${params.toString()}`,
      'Gmail list messages',
    );
    const labels = await labelNames(session);
    const { messages } = await fetchMessages(
      session,
      (list.messages ?? []).map((m) => m.id),
      labels,
    );
    const done = !list.nextPageToken;
    return {
      messages,
      deleted: [],
      cursor: encodeCursor(
        done
          ? { v: 1, phase: 'incremental', historyId }
          : {
              v: 1,
              phase: 'initial',
              historyId,
              pageToken: list.nextPageToken ?? '',
              since: sinceMs,
            },
      ),
      done,
    };
  },

  async incrementalSync(session, rawCursor): Promise<SyncPage> {
    const cursor = decodeCursor(rawCursor);
    if (cursor.phase !== 'incremental') throw new CursorExpiredError();
    const params = new URLSearchParams({ startHistoryId: cursor.historyId, maxResults: '500' });
    for (const t of ['messageAdded', 'messageDeleted', 'labelAdded', 'labelRemoved'])
      params.append('historyTypes', t);
    if (cursor.pageToken) params.set('pageToken', cursor.pageToken);
    const response = await authorizedRequest(session, `${API}/history?${params.toString()}`, {
      context: 'Gmail history',
      allowStatus: [404],
    });
    // 404: the history id is too old; a full resync is needed.
    if (response.status === 404) throw new CursorExpiredError('Gmail history expired');
    const history = await readJson<GmailHistoryResponse>(response);

    const changed = new Set<string>();
    const deleted = new Set<string>();
    for (const record of history.history ?? []) {
      for (const a of record.messagesAdded ?? []) {
        changed.add(a.message.id);
        deleted.delete(a.message.id);
      }
      for (const l of [...(record.labelsAdded ?? []), ...(record.labelsRemoved ?? [])])
        changed.add(l.message.id);
      for (const d of record.messagesDeleted ?? []) {
        deleted.add(d.message.id);
        changed.delete(d.message.id);
      }
    }
    const labels = changed.size ? await labelNames(session) : new Map<string, string>();
    const { messages, missing } = await fetchMessages(session, [...changed], labels);
    const refs: DeletedRef[] = [...deleted, ...missing].map((id) => ({ providerMessageId: id }));
    const done = !history.nextPageToken;
    return {
      messages,
      deleted: refs,
      cursor: encodeCursor(
        done
          ? { v: 1, phase: 'incremental', historyId: history.historyId }
          : {
              v: 1,
              phase: 'incremental',
              historyId: cursor.historyId,
              pageToken: history.nextPageToken,
            },
      ),
      done,
    };
  },

  async getMessage(session, providerMessageId) {
    const raw = await api<GmailMessage>(
      session,
      `/messages/${encodeURIComponent(providerMessageId)}?format=full`,
      'Gmail get message',
    );
    return normalizeGmailMessage(raw, await labelNames(session));
  },

  async sendMessage(session, draft) {
    const raw = Buffer.from(
      buildMimeMessage({ ...draft, fromAddress: session.accountEmail || draft.fromAddress }),
    ).toString('base64url');
    const body: { raw: string; threadId?: string } = { raw };
    if (draft.replyTo?.threadId) body.threadId = draft.replyTo.threadId;
    const sent = await api<{ id: string; threadId: string }>(
      session,
      '/messages/send',
      'Gmail send',
      { method: 'POST', body },
    );
    return { providerMessageId: sent.id, threadId: sent.threadId };
  },

  async markRead(session, ids, read) {
    await modify(session, ids, read ? [] : ['UNREAD'], read ? ['UNREAD'] : []);
  },

  async archive(session, ids) {
    await modify(session, ids, [], ['INBOX']);
  },

  async trash(session, ids) {
    await mapLimit(ids, FETCH_CONCURRENCY, (id) =>
      api(session, `/messages/${encodeURIComponent(id)}/trash`, 'Gmail trash', { method: 'POST' }),
    );
  },

  async getAttachment(session, providerMessageId, partId) {
    const raw = await api<GmailMessage>(
      session,
      `/messages/${encodeURIComponent(providerMessageId)}?format=full`,
      'Gmail get message',
    );
    const part = findPart(raw.payload, partId);
    if (!part) throw new ProviderError('Attachment not found', 404);
    let data: Buffer;
    if (part.body?.attachmentId) {
      const res = await api<{ data: string }>(
        session,
        `/messages/${encodeURIComponent(providerMessageId)}/attachments/${encodeURIComponent(part.body.attachmentId)}`,
        'Gmail get attachment',
      );
      data = decodeBase64Url(res.data);
    } else {
      data = decodeBase64Url(part.body?.data ?? '');
    }
    return {
      filename: part.filename || 'attachment',
      mimeType: part.mimeType ?? 'application/octet-stream',
      data,
    };
  },
} satisfies EmailProvider;

export default gmailProvider;
