/** Returns `tz` if the runtime knows it, else the system timezone. */
export function resolveTimeZone(tz: string | null | undefined): string {
  if (tz) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
      return tz;
    } catch {
      // fall through
    }
  }
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

function partsInZone(date: Date, timeZone: string) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const map: Record<string, number> = {};
  for (const p of fmt.formatToParts(date)) if (p.type !== 'literal') map[p.type] = Number(p.value);
  return {
    year: map.year ?? 1970,
    month: map.month ?? 1,
    day: map.day ?? 1,
    hour: map.hour ?? 0,
    minute: map.minute ?? 0,
    second: map.second ?? 0,
  };
}

/** Offset of `timeZone` from UTC at `date`, in minutes (e.g. -300 for New York in winter). */
export function timeZoneOffsetMinutes(date: Date, timeZone: string): number {
  const p = partsInZone(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60_000);
}

/** The instant of local midnight (start of "today") in `timeZone`. */
export function startOfDayInTimeZone(now: Date, timeZone: string): Date {
  const p = partsInZone(now, timeZone);
  const guess = Date.UTC(p.year, p.month - 1, p.day);
  let result = guess - timeZoneOffsetMinutes(new Date(guess), timeZone) * 60_000;
  // Re-check once in case a DST transition sits between the guess and midnight.
  const corrected = guess - timeZoneOffsetMinutes(new Date(result), timeZone) * 60_000;
  if (corrected !== result) result = corrected;
  return new Date(result);
}

/** ISO 8601 with the zone's offset, e.g. `2026-12-18T09:15:00-05:00`. */
export function formatIsoInTimeZone(date: Date, timeZone: string): string {
  const p = partsInZone(date, timeZone);
  const offset = timeZoneOffsetMinutes(date, timeZone);
  const sign = offset >= 0 ? '+' : '-';
  const abs = Math.abs(offset);
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  );
}
