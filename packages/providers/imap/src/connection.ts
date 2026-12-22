import { createHash } from 'node:crypto';
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import { ProviderAuthError, ProviderError, errorMessage } from '@emailbucket/core';

export type Security = 'tls' | 'starttls' | 'none';

export interface ServerSettings {
  email: string;
  username: string;
  password: string;
  imapHost: string;
  imapPort: number;
  imapSecurity: Security;
  smtpHost: string;
  smtpPort: number;
  smtpSecurity: Security;
  saveSent: 'auto' | 'yes' | 'no';
}

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|::1|\[::1\])$/i;

function security(value: string | undefined, fallback: Security): Security {
  return value === 'tls' || value === 'starttls' || value === 'none' ? value : fallback;
}

function port(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : fallback;
}

/** Google shows app passwords as "abcd efgh ijkl mnop"; Gmail wants them without the spaces. */
function appPassword(password: string, imapHost: string): string {
  return /(^|\.)gmail\.com$/.test(imapHost) && /^[a-z]{4}( [a-z]{4}){3}$/i.test(password.trim())
    ? password.replace(/\s/g, '')
    : password;
}

/** Reads stored or entered values into settings, filling the usual defaults. */
export function readSettings(values: Record<string, string>): ServerSettings {
  const email = (values.email ?? '').trim();
  const domain = email.split('@')[1]?.toLowerCase() ?? '';
  const imapHost = (values.imapHost || (domain ? `imap.${domain}` : '')).trim().toLowerCase();
  const smtpHost = (values.smtpHost || (domain ? `smtp.${domain}` : '')).trim().toLowerCase();
  const imapSecurity = security(values.imapSecurity, 'tls');
  const smtpSecurity = security(values.smtpSecurity, 'tls');
  const settings: ServerSettings = {
    email,
    username: (values.username || email).trim(),
    password: appPassword(values.password ?? '', imapHost),
    imapHost,
    imapPort: port(values.imapPort, imapSecurity === 'tls' ? 993 : 143),
    imapSecurity,
    smtpHost,
    smtpPort: port(values.smtpPort, smtpSecurity === 'tls' ? 465 : 587),
    smtpSecurity,
    saveSent: values.saveSent === 'yes' || values.saveSent === 'no' ? values.saveSent : 'auto',
  };
  for (const [host, sec] of [
    [settings.imapHost, settings.imapSecurity],
    [settings.smtpHost, settings.smtpSecurity],
  ] as const) {
    // Passwords never cross a network in the clear.
    if (sec === 'none' && !LOOPBACK.test(host))
      throw new ProviderError(
        `Connections without encryption are only allowed to this machine, not ${host}. Choose SSL/TLS or STARTTLS.`,
      );
    if (!/^[a-z0-9.-]+$|^\[[0-9a-f:]+\]$/i.test(host))
      throw new ProviderError(`"${host}" is not a server name`);
  }
  return settings;
}

/** The settings as stored for the account. */
export function storeSettings(s: ServerSettings): Record<string, string> {
  return {
    email: s.email,
    username: s.username,
    password: s.password,
    imapHost: s.imapHost,
    imapPort: String(s.imapPort),
    imapSecurity: s.imapSecurity,
    smtpHost: s.smtpHost,
    smtpPort: String(s.smtpPort),
    smtpSecurity: s.smtpSecurity,
    saveSent: s.saveSent,
  };
}

const APP_PASSWORD_HINT =
  'If the account uses 2-step verification, create an app password and use it here.';

/** Turns socket and server errors into messages the user can act on. */
export function explain(err: unknown, what: 'IMAP' | 'SMTP', host: string, portNo: number): Error {
  if (err instanceof ProviderError) return err;
  const e = err as {
    authenticationFailed?: boolean;
    code?: string;
    responseCode?: number;
    serverResponseCode?: string;
    responseText?: string;
    response?: string;
  };
  const server = (e.responseText ?? e.response ?? '').toString().slice(0, 200);
  if (
    e.authenticationFailed ||
    e.serverResponseCode === 'AUTHENTICATIONFAILED' ||
    e.code === 'EAUTH' ||
    e.responseCode === 535
  ) {
    return new ProviderAuthError(
      `${host} refused the user name or password${server ? ` (${server})` : ''}.`,
      APP_PASSWORD_HINT,
    );
  }
  switch (e.code) {
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return new ProviderError(`Can't find the ${what} server ${host}. Check the server name.`);
    case 'ECONNREFUSED':
      return new ProviderError(`${host} refused the connection on port ${portNo}. Check the port.`);
    case 'ETIMEDOUT':
    case 'ETIMEOUT':
    case 'ECONNECTION':
    case 'ESOCKET':
    case 'ECONNRESET':
    case 'EPIPE':
    case 'NoConnection':
      return new ProviderError(
        `Couldn't talk to the ${what} server ${host}:${portNo} (${errorMessage(err)}). Check the port and security setting.`,
      );
    case 'CERT_HAS_EXPIRED':
    case 'DEPTH_ZERO_SELF_SIGNED_CERT':
    case 'SELF_SIGNED_CERT_IN_CHAIN':
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
    case 'ERR_TLS_CERT_ALTNAME_INVALID':
      return new ProviderError(
        `${host}'s security certificate isn't valid (${e.code}). EmailBucket won't send your password there.`,
      );
  }
  return new ProviderError(`${what} error from ${host}: ${errorMessage(err)}`);
}

// ── IMAP connections ──────────────────────────────────────────────────────

interface Pooled {
  client: ImapFlow;
  queue: Promise<unknown>;
  timer?: NodeJS.Timeout;
}

const IDLE_CLOSE_MS = 60_000;
const pool = new Map<string, Pooled>();

function keyOf(s: ServerSettings): string {
  // The password is part of the key, so a changed password never reuses an old login.
  return createHash('sha256')
    .update([s.imapHost, s.imapPort, s.imapSecurity, s.username, s.password].join('\0'))
    .digest('hex');
}

/** For tests: behave like a server without CONDSTORE, to exercise the fallback. */
export const testOptions = { disableCondstore: false };

export function newImapClient(s: ServerSettings): ImapFlow {
  const client = new ImapFlow({
    host: s.imapHost,
    port: s.imapPort,
    secure: s.imapSecurity === 'tls',
    doSTARTTLS:
      s.imapSecurity === 'starttls' ? true : s.imapSecurity === 'none' ? false : undefined,
    auth: { user: s.username, pass: s.password },
    logger: false,
    disableAutoIdle: true,
    disableAutoEnable: testOptions.disableCondstore,
    clientInfo: { name: 'EmailBucket' },
    connectionTimeout: 20_000,
    greetingTimeout: 15_000,
    socketTimeout: 5 * 60_000,
    tls: { minVersion: 'TLSv1.2' },
  });
  // Errors also reject the running command; this keeps an idle socket error from crashing the process.
  client.on('error', () => {});
  return client;
}

async function connect(s: ServerSettings): Promise<ImapFlow> {
  const client = newImapClient(s);
  try {
    await client.connect();
  } catch (err) {
    client.close();
    throw explain(err, 'IMAP', s.imapHost, s.imapPort);
  }
  return client;
}

/**
 * Runs `fn` with a signed-in IMAP connection for this account. Connections are
 * kept for a minute so a sync's pages don't each sign in again, and calls for one
 * account run one at a time.
 */
export async function withImap<T>(
  s: ServerSettings,
  fn: (client: ImapFlow) => Promise<T>,
): Promise<T> {
  const key = keyOf(s);
  let entry = pool.get(key);
  if (!entry) {
    entry = { client: null as unknown as ImapFlow, queue: Promise.resolve() };
    pool.set(key, entry);
  }
  const slot = entry;
  const run = async (): Promise<T> => {
    if (slot.timer) clearTimeout(slot.timer);
    if (!slot.client || !slot.client.usable) slot.client = await connect(s);
    try {
      return await fn(slot.client);
    } catch (err) {
      if (!slot.client.usable) pool.delete(key);
      throw explain(err, 'IMAP', s.imapHost, s.imapPort);
    } finally {
      slot.timer = setTimeout(() => {
        if (pool.get(key) === slot) pool.delete(key);
        void slot.client?.logout().catch(() => slot.client.close());
      }, IDLE_CLOSE_MS);
      slot.timer.unref();
    }
  };
  const result = slot.queue.then(run, run);
  slot.queue = result.catch(() => undefined);
  return result;
}

// ── SMTP ──────────────────────────────────────────────────────────────────

export function smtpTransport(s: ServerSettings) {
  return nodemailer.createTransport({
    host: s.smtpHost,
    port: s.smtpPort,
    secure: s.smtpSecurity === 'tls',
    requireTLS: s.smtpSecurity === 'starttls',
    ignoreTLS: s.smtpSecurity === 'none',
    auth: { user: s.username, pass: s.password },
    connectionTimeout: 20_000,
    greetingTimeout: 15_000,
    socketTimeout: 60_000,
    tls: { minVersion: 'TLSv1.2' },
    name: 'emailbucket.local',
  });
}

/** Providers that already put a copy in Sent when mail goes out over SMTP. */
export function serverSavesSent(s: ServerSettings): boolean {
  if (s.saveSent !== 'auto') return s.saveSent === 'no';
  return /(^|\.)(gmail\.com|googlemail\.com|office365\.com|outlook\.com|hotmail\.com|live\.com)$/.test(
    s.smtpHost,
  );
}
