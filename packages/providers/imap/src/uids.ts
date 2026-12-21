/**
 * Compact sets of IMAP UIDs, stored in the sync cursor as "1:40,42,50:51".
 * UIDs only grow within a folder, so mail kept over years stays a short string.
 */

export function parseUidSet(text: string | undefined): number[] {
  if (!text) return [];
  const out: number[] = [];
  for (const part of text.split(',')) {
    if (!part) continue;
    const [a, b] = part.split(':');
    const start = Number(a);
    const end = b === undefined ? start : Number(b);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start)
      throw new Error(`Bad UID set: ${part}`);
    for (let uid = start; uid <= end; uid++) out.push(uid);
  }
  return out;
}

export function formatUidSet(uids: Iterable<number>): string {
  const sorted = [...new Set(uids)].sort((a, b) => a - b);
  const parts: string[] = [];
  let i = 0;
  while (i < sorted.length) {
    const start = sorted[i] as number;
    let end = start;
    while (i + 1 < sorted.length && sorted[i + 1] === end + 1) end = sorted[++i] as number;
    parts.push(start === end ? String(start) : `${start}:${end}`);
    i++;
  }
  return parts.join(',');
}

/** Splits a list into chunks, so one IMAP command line stays a reasonable size. */
export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
