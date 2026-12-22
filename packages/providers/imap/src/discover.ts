/**
 * Finds the IMAP and SMTP servers for an address, the way desktop mail apps do:
 *
 * 1. the domain's own autoconfig file (over HTTPS only),
 * 2. Mozilla's ISPDB directory, for the domain and for its mail exchanger's domain
 *    (only the domain is sent, never the address),
 * 3. DNS service records (RFC 6186),
 * 4. trying imap./mail./smtp. at the domain with a verified TLS connection.
 *
 * Nothing here signs in: the user checks the result by entering the password.
 */
import { resolveSrv as dnsResolveSrv } from 'node:dns/promises';
import { connect as netConnect } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import type { DiscoveredSettings, DiscoveryContext } from '@emailbucket/core';
import type { Security } from './connection.js';

export interface Server {
  host: string;
  port: number;
  security: Exclude<Security, 'none'>;
  /** The user name, when it is not the full address. */
  username?: string;
}

export interface Found {
  imap?: Server;
  smtp?: Server;
  /** The service lists only OAuth sign-in. */
  oauthOnly?: boolean;
}

export interface DiscoverDeps {
  resolveSrv(
    name: string,
  ): Promise<{ name: string; port: number; priority: number; weight: number }[]>;
  /** Resolves when a connection (verified TLS when `tls`) opens within the time limit. */
  probe(host: string, port: number, tls: boolean, signal: AbortSignal): Promise<boolean>;
}

export const ISPDB_URL = 'https://autoconfig.thunderbird.net/v1.1/';
const MAX_XML = 128 * 1024;
const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;

// ── Autoconfig XML ────────────────────────────────────────────────────────

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function text(block: string, tag: string): string[] {
  const out: string[] = [];
  for (const m of block.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, 'gi'))) {
    out.push((m[1] ?? '').trim().replace(/&(\w+);/g, (all, e: string) => ENTITIES[e] ?? all));
  }
  return out;
}

function fill(value: string, email: string): string {
  const [local = '', domain = ''] = email.split('@');
  return value
    .replace(/%EMAILADDRESS%/g, email)
    .replace(/%EMAILLOCALPART%/g, local)
    .replace(/%EMAILDOMAIN%/g, domain);
}

/** Servers a password can sign in to, best first: SSL/TLS before STARTTLS, never plain. */
function servers(xml: string, element: string, type: string, email: string) {
  const usable: Server[] = [];
  let oauthOnly = false;
  const re = new RegExp(`<${element}\\s+type=["']${type}["']\\s*>([\\s\\S]*?)</${element}>`, 'gi');
  for (const m of xml.matchAll(re)) {
    const block = m[1] ?? '';
    const host = fill(text(block, 'hostname')[0] ?? '', email).toLowerCase();
    const socket = (text(block, 'socketType')[0] ?? '').toUpperCase();
    const auth = text(block, 'authentication').map((a) => a.toLowerCase());
    const security = socket === 'SSL' ? 'tls' : socket === 'STARTTLS' ? 'starttls' : null;
    if (!security || !HOST.test(host)) continue;
    const password =
      auth.length === 0 || auth.some((a) => a.startsWith('password-') || a === 'plain');
    if (!password) {
      if (auth.includes('oauth2')) oauthOnly = true;
      continue;
    }
    const portText = Number(text(block, 'port')[0]);
    const fallbackPort =
      element === 'incomingServer'
        ? security === 'tls'
          ? 993
          : 143
        : security === 'tls'
          ? 465
          : 587;
    const port =
      Number.isInteger(portText) && portText > 0 && portText < 65536 ? portText : fallbackPort;
    const username = fill(text(block, 'username')[0] ?? '', email);
    usable.push({
      host,
      port,
      security,
      ...(username && username !== email ? { username } : {}),
    });
  }
  usable.sort((a, b) => Number(a.security === 'starttls') - Number(b.security === 'starttls'));
  return { server: usable[0], oauthOnly };
}

/** Reads a Thunderbird autoconfig (config-v1.1.xml) document. */
export function parseAutoconfig(xml: string, email: string): Found | null {
  if (!/<clientConfig[\s>]/i.test(xml)) return null;
  const imap = servers(xml, 'incomingServer', 'imap', email);
  const smtp = servers(xml, 'outgoingServer', 'smtp', email);
  if (!imap.server && !imap.oauthOnly) return null;
  return {
    ...(imap.server ? { imap: imap.server } : {}),
    ...(smtp.server ? { smtp: smtp.server } : {}),
    ...(!imap.server && imap.oauthOnly ? { oauthOnly: true } : {}),
  };
}

/** Fetches a small document over HTTPS, following at most three HTTPS redirects. */
async function fetchXml(ctx: DiscoveryContext, url: string): Promise<string | null> {
  let current = url;
  try {
    for (let hop = 0; hop < 4; hop++) {
      const res = await ctx.fetch(current, {
        redirect: 'manual',
        signal: ctx.signal,
        headers: { accept: 'application/xml, text/xml' },
      });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) return null;
        const next = new URL(location, current);
        if (next.protocol !== 'https:') return null;
        current = next.href;
        continue;
      }
      if (!res.ok) return null;
      if (Number(res.headers.get('content-length') ?? 0) > MAX_XML) return null;
      const body = await res.text();
      return body.length > MAX_XML ? null : body;
    }
  } catch (err) {
    ctx.logger.debug({ url: current, err: String(err) }, 'autoconfig lookup failed');
  }
  return null;
}

// ── DNS ──────────────────────────────────────────────────────────────────

/** The registrable part of a host name, roughly: mx1.mail.example.co.uk -> example.co.uk. */
export function baseDomain(host: string): string {
  const labels = host.toLowerCase().replace(/\.$/, '').split('.');
  if (labels.length <= 2) return labels.join('.');
  const second = labels.at(-2) ?? '';
  const tld = labels.at(-1) ?? '';
  const short = tld.length === 2 && /^(co|com|ac|org|net|gov|edu|ne|or)$/.test(second);
  return labels.slice(short ? -3 : -2).join('.');
}

async function srv(
  deps: DiscoverDeps,
  name: string,
  security: Server['security'],
): Promise<Server | undefined> {
  try {
    const records = await deps.resolveSrv(name);
    const best = records
      .filter((r) => r.name && r.name !== '.' && r.port > 0)
      .sort((a, b) => a.priority - b.priority || b.weight - a.weight)[0];
    const host = best?.name.toLowerCase().replace(/\.$/, '');
    return best && host && HOST.test(host) ? { host, port: best.port, security } : undefined;
  } catch {
    return undefined;
  }
}

/** RFC 6186 service records. Implicit TLS is preferred over STARTTLS. */
async function fromSrv(deps: DiscoverDeps, domain: string): Promise<Found | null> {
  const [imaps, imap, submissions, submission] = await Promise.all([
    srv(deps, `_imaps._tcp.${domain}`, 'tls'),
    srv(deps, `_imap._tcp.${domain}`, 'starttls'),
    srv(deps, `_submissions._tcp.${domain}`, 'tls'),
    srv(deps, `_submission._tcp.${domain}`, 'starttls'),
  ]);
  const incoming = imaps ?? imap;
  if (!incoming) return null;
  const outgoing = submissions ?? submission;
  return { imap: incoming, ...(outgoing ? { smtp: outgoing } : {}) };
}

// ── Probing ──────────────────────────────────────────────────────────────

const PROBE_MS = 4000;

/** Opens a connection (with a verified certificate for TLS) and closes it again. */
export function probe(
  host: string,
  port: number,
  tls: boolean,
  signal: AbortSignal,
): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = tls
      ? tlsConnect({
          host,
          port,
          servername: host,
          minVersion: 'TLSv1.2',
          rejectUnauthorized: true,
        })
      : netConnect({ host, port });
    const done = (ok: boolean) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      socket.destroy();
      resolve(ok);
    };
    const abort = () => done(false);
    const timer = setTimeout(abort, PROBE_MS);
    signal.addEventListener('abort', abort);
    socket.once(tls ? 'secureConnect' : 'connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

async function firstOpen(
  deps: DiscoverDeps,
  candidates: Server[],
  signal: AbortSignal,
): Promise<Server | undefined> {
  const results = await Promise.all(
    candidates.map((c) => deps.probe(c.host, c.port, c.security === 'tls', signal)),
  );
  return candidates[results.indexOf(true)];
}

function imapCandidates(domain: string): Server[] {
  return [`imap.${domain}`, `mail.${domain}`].flatMap((host) => [
    { host, port: 993, security: 'tls' as const },
    { host, port: 143, security: 'starttls' as const },
  ]);
}

function smtpCandidates(domain: string): Server[] {
  return [`smtp.${domain}`, `mail.${domain}`].flatMap((host) => [
    { host, port: 465, security: 'tls' as const },
    { host, port: 587, security: 'starttls' as const },
  ]);
}

// ── App passwords ────────────────────────────────────────────────────────

/** Services that refuse the normal password over IMAP, and where to make an app password. */
const APP_PASSWORDS: { host: RegExp; help: NonNullable<DiscoveredSettings['passwordHelp']> }[] = [
  {
    host: /^imap\.gmail\.com$/,
    help: {
      text: 'Gmail needs an app password here, not your normal password. Create one named "EmailBucket" and paste the 16 letters below. If Google says app passwords aren\'t available, turn on 2-Step Verification first. Work or school Google accounts can only do this if their admin allows it.',
      links: [
        { label: 'Create an app password', url: 'https://myaccount.google.com/apppasswords' },
        {
          label: 'Turn on 2-Step Verification',
          url: 'https://myaccount.google.com/signinoptions/twosv',
        },
      ],
    },
  },
];

export function passwordHelpFor(imapHost: string): DiscoveredSettings['passwordHelp'] {
  return APP_PASSWORDS.find((a) => a.host.test(imapHost))?.help;
}

// ── Putting it together ──────────────────────────────────────────────────

const defaultDeps: DiscoverDeps = { resolveSrv: dnsResolveSrv, probe };

function describe(imap: Server, smtp: Server): string {
  return imap.host === smtp.host ? imap.host : `${imap.host} and ${smtp.host}`;
}

function values(imap: Server, smtp: Server): Record<string, string> {
  return {
    imapHost: imap.host,
    imapPort: String(imap.port),
    imapSecurity: imap.security,
    smtpHost: smtp.host,
    smtpPort: String(smtp.port),
    smtpSecurity: smtp.security,
    ...((imap.username ?? smtp.username) ? { username: imap.username ?? smtp.username ?? '' } : {}),
  };
}

export async function discoverServers(
  ctx: DiscoveryContext,
  email: string,
  mx: string[],
  deps: DiscoverDeps = defaultDeps,
): Promise<DiscoveredSettings> {
  const domain = (email.split('@')[1] ?? '').toLowerCase();
  const mxDomain = mx[0] ? baseDomain(mx[0]) : null;
  const query = `?emailaddress=${encodeURIComponent(email)}`;

  const lookups: { source: DiscoveredSettings['source']; run: () => Promise<Found | null> }[] = [
    {
      source: 'autoconfig',
      run: async () => {
        const xml =
          (await fetchXml(ctx, `https://autoconfig.${domain}/mail/config-v1.1.xml${query}`)) ??
          (await fetchXml(
            ctx,
            `https://${domain}/.well-known/autoconfig/mail/config-v1.1.xml${query}`,
          ));
        return xml ? parseAutoconfig(xml, email) : null;
      },
    },
    {
      source: 'directory',
      run: async () => {
        const xml = await fetchXml(ctx, ISPDB_URL + encodeURIComponent(domain));
        return xml ? parseAutoconfig(xml, email) : null;
      },
    },
    {
      source: 'directory',
      run: async () => {
        if (!mxDomain || mxDomain === domain) return null;
        const xml = await fetchXml(ctx, ISPDB_URL + encodeURIComponent(mxDomain));
        return xml ? parseAutoconfig(xml, email) : null;
      },
    },
    { source: 'dns', run: () => fromSrv(deps, domain) },
  ];
  const found = await Promise.all(lookups.map((l) => l.run().catch(() => null)));

  // The best source with an IMAP server wins; SMTP comes from it or the next best.
  const withImap = found.findIndex((f) => f?.imap);
  const imap = withImap >= 0 ? found[withImap]?.imap : undefined;
  if (imap) {
    const source = lookups[withImap]?.source ?? 'guess';
    const smtp = found[withImap]?.smtp ??
      found.find((f) => f?.smtp)?.smtp ??
      (await firstOpen(deps, smtpCandidates(domain), ctx.signal)) ?? {
        host: `smtp.${domain}`,
        port: 465,
        security: 'tls' as const,
      };
    const help = passwordHelpFor(imap.host);
    return {
      values: values(imap, smtp),
      source,
      summary: describe(imap, smtp),
      ...(help ? { passwordHelp: help } : {}),
    };
  }
  if (found.some((f) => f?.oauthOnly)) {
    return {
      values: {},
      source: lookups[found.findIndex((f) => f?.oauthOnly)]?.source ?? 'directory',
      summary: '',
      oauthOnly: true,
    };
  }

  const [probedImap, probedSmtp] = await Promise.all([
    firstOpen(deps, imapCandidates(domain), ctx.signal),
    firstOpen(deps, smtpCandidates(domain), ctx.signal),
  ]);
  const guessImap = probedImap ?? { host: `imap.${domain}`, port: 993, security: 'tls' as const };
  const guessSmtp = probedSmtp ?? { host: `smtp.${domain}`, port: 465, security: 'tls' as const };
  return {
    values: values(guessImap, guessSmtp),
    source: probedImap ? 'probe' : 'guess',
    summary: describe(guessImap, guessSmtp),
  };
}
