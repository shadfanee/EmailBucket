import {
  authorizedRequest,
  CursorExpiredError,
  fetchWithRetry,
  mapLimit,
  ProviderAuthError,
  ProviderError,
  readJson,
  toProviderError,
  type DeletedRef,
  type EmailProvider,
  type Folder,
  type NormalizedMessage,
  type OAuthTokens,
  type ProviderContext,
  type ProviderSession,
  type SyncPage,
} from '@emailbucket/core';
import type {
  GraphAttachment,
  GraphMessage,
  GraphPage,
  GraphUser,
  MicrosoftTokenResponse,
} from './api-types.js';
import { normalizeGraphMessage, toRecipients } from './normalize.js';

export { normalizeGraphMessage } from './normalize.js';

const GRAPH = 'https://graph.microsoft.com/v1.0';
const SCOPES = 'offline_access User.Read Mail.ReadWrite Mail.Send';
const PAGE_SIZE = 50;
const CONCURRENCY = 4;

/** Well-known Graph folders we sync, mapped to normalized folders. */
export const SYNCED_FOLDERS: [string, Folder][] = [
  ['inbox', 'inbox'],
  ['sentitems', 'sent'],
  ['archive', 'archive'],
  ['deleteditems', 'trash'],
];

const SELECT = [
  'id',
  'conversationId',
  'internetMessageId',
  'subject',
  'bodyPreview',
  'body',
  'from',
  'sender',
  'toRecipients',
  'ccRecipients',
  'bccRecipients',
  'receivedDateTime',
  'sentDateTime',
  'isRead',
  'isDraft',
  'hasAttachments',
  'categories',
].join(',');

/**
 * Immutable ids keep a message's id stable when it moves between folders, so
 * archive/trash don't orphan the local copy.
 */
const PREFER = [
  `odata.maxpagesize=${PAGE_SIZE}`,
  'IdType="ImmutableId"',
  'outlook.body-content-type="html"',
].join(', ');

const REAUTH_HINT =
  'Microsoft sign-ins can expire after long inactivity, a password change, or if access was revoked at account.microsoft.com or by your organization.';

// Monochrome mark (not Microsoft's logo).
const ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><rect x="3" y="5" width="10" height="14" rx="1.5"/><path d="M13 8h7.5v10H13M13 10l3.75 3L20.5 10"/><circle cx="8" cy="12" r="2.4"/></svg>';

interface FolderState {
  /** Next page to fetch in the current round. */
  next?: string;
  /** Delta link for the next round. */
  delta?: string;
  /** The folder doesn't exist in this mailbox (e.g. no Archive). */
  skipped?: boolean;
}

interface Cursor {
  v: 1;
  since: string;
  folders: Record<string, FolderState>;
}

function parseCursor(raw: string): Cursor {
  try {
    const c = JSON.parse(raw) as Cursor;
    if (c.v === 1 && c.folders) return c;
  } catch {
    // fall through
  }
  throw new CursorExpiredError('Unrecognized Outlook sync cursor');
}

function authority(ctx: ProviderContext): string {
  const tenant = (ctx.credentials.tenant || 'common').trim();
  return `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0`;
}

async function tokenRequest(
  ctx: ProviderContext,
  params: Record<string, string>,
): Promise<MicrosoftTokenResponse> {
  const response = await fetchWithRetry(ctx.fetch, `${authority(ctx)}/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: ctx.credentials.clientId ?? '',
      client_secret: ctx.credentials.clientSecret ?? '',
      scope: SCOPES,
      ...params,
    }).toString(),
  });
  if (!response.ok) {
    const err = await toProviderError(response, 'Microsoft token request');
    if (
      /invalid_grant|interaction_required|AADSTS(70008|700082|50173|50076|65001|700084)/i.test(
        err.message,
      )
    ) {
      throw new ProviderAuthError(err.message, REAUTH_HINT);
    }
    if (/invalid_client|AADSTS7000215|AADSTS7000222/i.test(err.message)) {
      throw new ProviderError(
        `${err.message}. Check the client ID and secret (and that the secret hasn't expired) in Settings → Providers.`,
        401,
      );
    }
    throw err;
  }
  return readJson<MicrosoftTokenResponse>(response);
}

function toTokens(res: MicrosoftTokenResponse): OAuthTokens {
  return {
    accessToken: res.access_token,
    ...(res.refresh_token ? { refreshToken: res.refresh_token } : {}),
    expiresAt: new Date(Date.now() + (res.expires_in ?? 3600) * 1000),
  };
}

async function graph<T>(
  session: ProviderSession,
  pathOrUrl: string,
  context: string,
  init: { method?: string; body?: unknown; allowStatus?: number[] } = {},
): Promise<{ status: number; data: T | null }> {
  const url = pathOrUrl.startsWith('https://') ? pathOrUrl : `${GRAPH}${pathOrUrl}`;
  const response = await authorizedRequest(session, url, {
    context,
    headers: { prefer: PREFER },
    ...(init.method ? { method: init.method } : {}),
    ...(init.body !== undefined ? { body: init.body } : {}),
    ...(init.allowStatus ? { allowStatus: init.allowStatus } : {}),
  });
  if (response.status === 202 || response.status === 204)
    return { status: response.status, data: null };
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return { status: response.status, data: null };
  }
  return { status: response.status, data: await readJson<T>(response) };
}

async function withAttachments(
  session: ProviderSession,
  messages: NormalizedMessage[],
): Promise<NormalizedMessage[]> {
  await mapLimit(
    messages.filter((m) => m.hasAttachments),
    CONCURRENCY,
    async (m) => {
      const { data } = await graph<GraphPage<GraphAttachment>>(
        session,
        `/me/messages/${encodeURIComponent(m.providerMessageId)}/attachments?$select=id,name,contentType,size,isInline`,
        'Outlook list attachments',
        { allowStatus: [404] },
      );
      m.attachments = (data?.value ?? []).map((a) => ({
        id: a.id,
        filename: a.name ?? 'attachment',
        mimeType: a.contentType ?? 'application/octet-stream',
        size: a.size ?? 0,
        ...(a.isInline ? { inline: true } : {}),
      }));
      m.hasAttachments = m.attachments.some((a) => !a.inline);
    },
  );
  return messages;
}

/** Fetches one delta page for the first folder that still has work in this round. */
async function syncStep(session: ProviderSession, cursor: Cursor): Promise<SyncPage> {
  const entry = SYNCED_FOLDERS.find(([wk]) => {
    const state = cursor.folders[wk];
    return !state || (!state.skipped && state.next);
  });
  if (!entry) return { messages: [], deleted: [], cursor: JSON.stringify(cursor), done: true };
  const [wellKnown, folder] = entry;
  const state = cursor.folders[wellKnown] ?? {};
  const url =
    state.next ??
    `${GRAPH}/me/mailFolders/${wellKnown}/messages/delta?$select=${SELECT}&$filter=${encodeURIComponent(`receivedDateTime ge ${cursor.since}`)}`;

  const { status, data } = await graph<GraphPage<GraphMessage>>(
    session,
    url,
    `Outlook sync (${wellKnown})`,
    {
      allowStatus: [404, 410],
    },
  );
  if (status === 410) throw new CursorExpiredError('Outlook delta token expired');
  if (status === 404 || !data) {
    // A missing well-known folder (some mailboxes have no Archive) is skipped.
    cursor.folders[wellKnown] = { skipped: true };
    return { messages: [], deleted: [], cursor: JSON.stringify(cursor), done: roundDone(cursor) };
  }

  const messages: NormalizedMessage[] = [];
  const deleted: DeletedRef[] = [];
  for (const item of data.value) {
    if (item['@removed']) deleted.push({ providerMessageId: item.id, folder });
    else if (!item.isDraft) messages.push(normalizeGraphMessage(item, folder));
  }
  await withAttachments(session, messages);

  if (data['@odata.nextLink']) {
    cursor.folders[wellKnown] = { ...state, next: data['@odata.nextLink'] };
  } else {
    cursor.folders[wellKnown] = { delta: data['@odata.deltaLink'] ?? state.delta ?? url };
  }
  return { messages, deleted, cursor: JSON.stringify(cursor), done: roundDone(cursor) };
}

/** True when every folder has finished the current round. */
function roundDone(cursor: Cursor): boolean {
  return SYNCED_FOLDERS.every(([wk]) => {
    const s = cursor.folders[wk];
    return Boolean(s && (s.skipped || !s.next));
  });
}

async function moveTo(
  session: ProviderSession,
  ids: string[],
  destinationId: string,
): Promise<void> {
  await mapLimit(ids, CONCURRENCY, (id) =>
    graph(session, `/me/messages/${encodeURIComponent(id)}/move`, 'Outlook move message', {
      method: 'POST',
      body: { destinationId },
    }),
  );
}

export const outlookProvider = {
  id: 'outlook',
  displayName: 'Outlook',
  icon: ICON,
  authType: 'oauth2',
  description:
    'Uses Microsoft Graph with your own app registration in Microsoft Entra ID. Choose "Accounts in any organizational directory and personal Microsoft accounts", add the redirect URI below as a Web platform redirect, and create a client secret.',
  setupUrl: 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade',
  reauthHint: REAUTH_HINT,
  detect: {
    domains: [
      /^(outlook|hotmail|live)\.[a-z]{2,3}(\.[a-z]{2})?$/,
      /^(msn|windowslive|passport)\.com$/,
    ],
    // Microsoft 365 on a custom domain.
    mx: [/\.protection\.outlook\.com$/, /\.mx\.microsoft$/],
    // Microsoft turned off password sign-in for IMAP and SMTP.
    imapPasswords: false,
  },
  credentialFields: [
    {
      key: 'clientId',
      label: 'Application (client) ID',
      type: 'text',
      required: true,
      secret: false,
      placeholder: '00000000-0000-0000-0000-000000000000',
    },
    {
      key: 'clientSecret',
      label: 'Client secret value',
      type: 'secret',
      required: true,
      secret: true,
      help: 'The secret’s Value, not its Secret ID.',
    },
    {
      key: 'tenant',
      label: 'Tenant',
      type: 'text',
      required: false,
      secret: false,
      defaultValue: 'common',
      help: '“common” allows personal (Outlook.com, Hotmail) and work or school accounts. Use a tenant ID to restrict to one organization.',
    },
  ],

  getAuthUrl(ctx, { state, codeChallenge, loginHint }) {
    const params = new URLSearchParams({
      client_id: ctx.credentials.clientId ?? '',
      response_type: 'code',
      redirect_uri: ctx.redirectUri,
      response_mode: 'query',
      scope: SCOPES,
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
    if (loginHint) params.set('login_hint', loginHint);
    return `${authority(ctx)}/authorize?${params.toString()}`;
  },

  async handleCallback(ctx, { code, codeVerifier }) {
    const tokens = toTokens(
      await tokenRequest(ctx, {
        grant_type: 'authorization_code',
        code,
        code_verifier: codeVerifier,
        redirect_uri: ctx.redirectUri,
      }),
    );
    const session: ProviderSession = {
      ctx,
      accountEmail: '',
      getAccessToken: async () => tokens.accessToken,
    };
    const { data: me } = await graph<GraphUser>(
      session,
      '/me?$select=mail,userPrincipalName,displayName',
      'Outlook profile',
    );
    const email = me?.mail || me?.userPrincipalName;
    if (!email)
      throw new ProviderError('Could not read the account’s email address from Microsoft Graph');
    return {
      tokens,
      profile: { email, ...(me?.displayName ? { displayName: me.displayName } : {}) },
    };
  },

  async refreshAccessToken(ctx, refreshToken) {
    return toTokens(
      await tokenRequest(ctx, { grant_type: 'refresh_token', refresh_token: refreshToken }),
    );
  },

  async initialSync(session, { since, resumeCursor }) {
    const cursor: Cursor = resumeCursor
      ? parseCursor(resumeCursor)
      : { v: 1, since: since.toISOString(), folders: {} };
    return syncStep(session, cursor);
  },

  async incrementalSync(session, raw) {
    const cursor = parseCursor(raw);
    // Start a new round when every folder has finished the previous one.
    const inRound = Object.values(cursor.folders).some((s) => s.next);
    if (!inRound) {
      for (const [wk] of SYNCED_FOLDERS) {
        const s = cursor.folders[wk];
        if (s?.delta) cursor.folders[wk] = { delta: s.delta, next: s.delta };
      }
    }
    return syncStep(session, cursor);
  },

  async getMessage(session, providerMessageId) {
    const { data } = await graph<GraphMessage & { parentFolderId?: string }>(
      session,
      `/me/messages/${encodeURIComponent(providerMessageId)}?$select=${SELECT},parentFolderId`,
      'Outlook get message',
    );
    if (!data) throw new ProviderError('Message not found', 404);
    let folder: Folder = 'other';
    for (const [wk, f] of SYNCED_FOLDERS) {
      const { data: info } = await graph<{ id: string }>(
        session,
        `/me/mailFolders/${wk}?$select=id`,
        'Outlook folder',
        {
          allowStatus: [404],
        },
      );
      if (info?.id === data.parentFolderId) {
        folder = f;
        break;
      }
    }
    const [message] = await withAttachments(session, [normalizeGraphMessage(data, folder)]);
    if (!message) throw new ProviderError('Message not found', 404);
    return message;
  },

  async sendMessage(session, draft) {
    const body = {
      contentType: draft.bodyFormat === 'html' ? 'HTML' : 'Text',
      content: draft.body,
    };
    if (draft.replyTo) {
      // createReply keeps the conversation and sets In-Reply-To/References.
      const { data: reply } = await graph<{ id: string; conversationId?: string }>(
        session,
        `/me/messages/${encodeURIComponent(draft.replyTo.providerMessageId)}/createReply`,
        'Outlook create reply',
        { method: 'POST', body: {} },
      );
      if (!reply) throw new ProviderError('Outlook did not create a reply draft');
      await graph(session, `/me/messages/${encodeURIComponent(reply.id)}`, 'Outlook update reply', {
        method: 'PATCH',
        body: {
          subject: draft.subject,
          body,
          toRecipients: toRecipients(draft.to),
          ccRecipients: toRecipients(draft.cc),
          bccRecipients: toRecipients(draft.bcc),
        },
      });
      await graph(
        session,
        `/me/messages/${encodeURIComponent(reply.id)}/send`,
        'Outlook send reply',
        { method: 'POST' },
      );
      // The sent copy gets a new id in Sent Items; the next sync picks it up.
      return { providerMessageId: null, threadId: reply.conversationId ?? draft.replyTo.threadId };
    }
    await graph(session, '/me/sendMail', 'Outlook send', {
      method: 'POST',
      body: {
        message: {
          subject: draft.subject,
          body,
          toRecipients: toRecipients(draft.to),
          ccRecipients: toRecipients(draft.cc),
          bccRecipients: toRecipients(draft.bcc),
        },
        saveToSentItems: true,
      },
    });
    // sendMail returns 202 without an id; the next sync picks up the sent copy.
    return { providerMessageId: null, threadId: null };
  },

  async markRead(session, ids, read) {
    await mapLimit(ids, CONCURRENCY, (id) =>
      graph(session, `/me/messages/${encodeURIComponent(id)}`, 'Outlook update message', {
        method: 'PATCH',
        body: { isRead: read },
      }),
    );
  },

  async archive(session, ids) {
    await moveTo(session, ids, 'archive');
  },

  async trash(session, ids) {
    await moveTo(session, ids, 'deleteditems');
  },

  async getAttachment(session, providerMessageId, attachmentId) {
    const base = `${GRAPH}/me/messages/${encodeURIComponent(providerMessageId)}/attachments/${encodeURIComponent(attachmentId)}`;
    const { data: meta } = await graph<GraphAttachment>(
      session,
      `${base}?$select=id,name,contentType,size`,
      'Outlook get attachment',
    );
    const response = await authorizedRequest(session, `${base}/$value`, {
      context: 'Outlook download attachment',
    });
    return {
      filename: meta?.name ?? 'attachment',
      mimeType: meta?.contentType ?? 'application/octet-stream',
      data: new Uint8Array(await response.arrayBuffer()),
    };
  },
} satisfies EmailProvider;

export default outlookProvider;
