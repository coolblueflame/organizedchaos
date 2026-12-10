import { describe, expect, it } from 'vitest';
import { durationInText, formatBoxLength } from './spokenDuration';
import { SELF_CARE } from '../eggs/content/extras';

describe('durationInText', () => {
  it('reads digits and number words, singular and plural', () => {
    expect(durationInText('Stand up and stretch for 60 seconds.')).toBe(60_000);
    expect(durationInText('Rub your ears for thirty seconds.')).toBe(30_000);
    expect(durationInText('Phone in another room for 20 minutes.')).toBe(20 * 60_000);
    expect(durationInText('Open a window for one minute.')).toBe(60_000);
    expect(durationInText('Forty seconds, and the room stops nagging.')).toBe(40_000);
  });

  it('reads hyphenated and "a minute" forms', () => {
    expect(durationInText('Two-minute tidy: one surface.')).toBe(2 * 60_000);
    expect(durationInText('Blink slowly at something green for a minute.')).toBe(60_000);
  });

  it('takes the first duration when there are several', () => {
    expect(durationInText('Walk for five minutes, then sit for one minute.')).toBe(5 * 60_000);
  });

  it('ignores counts with no time unit, and the ordinal "a second"', () => {
    expect(durationInText('Breathe in for four, hold for four, out for six.')).toBeNull();
    expect(durationInText('Roll your shoulders backwards five times.')).toBeNull();
    expect(durationInText('Pour a second glass of water.')).toBeNull();
    expect(durationInText('Write down one thing that went well today.')).toBeNull();
  });

  it('gives every timed self-care line a sensible box', () => {
    const timed = SELF_CARE.filter((line) => durationInText(line) !== null);
    // Most breaks do not name a length; a handful do, and those are the point.
    expect(timed.length).toBeGreaterThan(10);
    for (const line of timed) {
      const ms = durationInText(line)!;
      expect(ms, line).toBeGreaterThanOrEqual(10_000);
      expect(ms, line).toBeLessThanOrEqual(30 * 60_000);
    }
  });
});

describe('formatBoxLength', () => {
  it('says seconds, minutes, or both', () => {
    expect(formatBoxLength(30_000)).toBe('30s');
    expect(formatBoxLength(120_000)).toBe('2m');
    expect(formatBoxLength(90_000)).toBe('1m 30s');
  });
});
