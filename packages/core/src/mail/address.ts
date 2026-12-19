import type { EmailAddress } from '../types.js';

// Practical (not RFC-complete) check used before sending.
const EMAIL_RE =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

export function isValidEmail(address: string): boolean {
  return address.length <= 254 && EMAIL_RE.test(address);
}

/** Splits a header on commas that are not inside quotes or angle brackets. */
function splitAddressList(header: string): string[] {
  const out: string[] = [];
  let current = '';
  let inQuotes = false;
  let depth = 0;
  for (let i = 0; i < header.length; i++) {
    const ch = header[i];
    if (ch === '\\' && inQuotes) {
      current += ch + (header[i + 1] ?? '');
      i++;
      continue;
    }
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && ch === '<') depth++;
    else if (!inQuotes && ch === '>') depth = Math.max(0, depth - 1);
    if ((ch === ',' || ch === ';') && !inQuotes && depth === 0) {
      if (current.trim()) out.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

function unquote(name: string): string {
  let n = name.trim();
  if (n.startsWith('"') && n.endsWith('"') && n.length >= 2)
    n = n.slice(1, -1).replace(/\\(.)/g, '$1');
  return n.trim();
}

/** Parses one address like `"Doe, Jane" <jane@example.com>` or `jane@example.com`. */
export function parseAddress(raw: string): EmailAddress | null {
  const text = raw.trim();
  if (!text) return null;
  const angle = text.match(/^(.*)<([^<>]+)>\s*$/s);
  if (angle) {
    const address = (angle[2] ?? '').trim();
    const name = unquote(angle[1] ?? '');
    if (!address) return null;
    return name && name !== address ? { name, address } : { address };
  }
  const bare = text.replace(/\(.*?\)/g, '').trim();
  return bare.includes('@') ? { address: bare } : null;
}

export function parseAddressList(header: string | null | undefined): EmailAddress[] {
  if (!header) return [];
  return splitAddressList(header)
    .map(parseAddress)
    .filter((a): a is EmailAddress => a !== null);
}

export function formatAddress(addr: EmailAddress): string {
  if (!addr.name) return addr.address;
  const needsQuotes = /[",;:<>@()[\]\\]/.test(addr.name);
  const name = needsQuotes ? `"${addr.name.replace(/(["\\])/g, '\\$1')}"` : addr.name;
  return `${name} <${addr.address}>`;
}

/** Accepts "a@b.com" or "Name <a@b.com>" strings and returns validated addresses. */
export function toAddresses(values: string[]): { valid: EmailAddress[]; invalid: string[] } {
  const valid: EmailAddress[] = [];
  const invalid: string[] = [];
  for (const value of values) {
    const parsed = parseAddress(value);
    if (parsed && isValidEmail(parsed.address)) valid.push(parsed);
    else invalid.push(value);
  }
  return { valid, invalid };
}
