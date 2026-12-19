import { describe, expect, it } from 'vitest';
import { formatIsoInTimeZone, resolveTimeZone, startOfDayInTimeZone } from './time.js';

describe('timezone helpers', () => {
  it('finds local midnight in a zone west of UTC', () => {
    const now = new Date('2026-12-18T03:30:00Z'); // still Dec 17 in New York
    expect(startOfDayInTimeZone(now, 'America/New_York').toISOString()).toBe(
      '2026-12-17T05:00:00.000Z',
    );
  });

  it('finds local midnight in a zone east of UTC', () => {
    const now = new Date('2026-12-18T23:30:00Z'); // already Dec 19 in Tokyo
    expect(startOfDayInTimeZone(now, 'Asia/Tokyo').toISOString()).toBe('2026-12-18T15:00:00.000Z');
  });

  it('handles DST days', () => {
    const now = new Date('2026-03-08T18:00:00Z'); // US spring-forward day
    expect(startOfDayInTimeZone(now, 'America/New_York').toISOString()).toBe(
      '2026-03-08T05:00:00.000Z',
    );
  });

  it('formats ISO 8601 with offset', () => {
    expect(formatIsoInTimeZone(new Date('2026-12-18T14:15:00Z'), 'America/New_York')).toBe(
      '2026-12-18T09:15:00-05:00',
    );
    expect(formatIsoInTimeZone(new Date('2026-12-18T14:15:00Z'), 'Asia/Kolkata')).toBe(
      '2026-12-18T19:45:00+05:30',
    );
  });

  it('falls back for unknown zones', () => {
    expect(resolveTimeZone('Mars/Olympus')).toBe(resolveTimeZone(null));
    expect(resolveTimeZone('Europe/Paris')).toBe('Europe/Paris');
  });
});
