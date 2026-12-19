import { describe, expect, it } from 'vitest';
import { alertMoment, appDayIn, nextAlert, shiftDayKey, zonedMoment, type AlertSpec } from './alertSchedule';

const iso = (ms: number | undefined) => (ms === undefined ? undefined : new Date(ms).toISOString());

describe('zonedMoment', () => {
  it('resolves wall-clock time through the zone, not the host', () => {
    expect(iso(zonedMoment('2027-01-10', '17:00', 'America/Regina'))).toBe('2027-01-10T23:00:00.000Z');
    expect(iso(zonedMoment('2027-01-10', '17:00', 'Asia/Tokyo'))).toBe('2027-01-10T08:00:00.000Z');
  });

  it('follows daylight saving on either side of the change', () => {
    // Toronto springs forward on 2027-03-14.
    expect(iso(zonedMoment('2027-03-13', '18:00', 'America/Toronto'))).toBe('2027-03-13T23:00:00.000Z');
    expect(iso(zonedMoment('2027-03-14', '18:00', 'America/Toronto'))).toBe('2027-03-14T22:00:00.000Z');
  });
});

describe('app-days', () => {
  it('shifts keys across month and year ends', () => {
    expect(shiftDayKey('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDayKey('2027-03-01', -1)).toBe('2027-02-28');
  });

  it('puts the small hours on the previous app-day', () => {
    const tz = 'America/Regina';
    expect(appDayIn(zonedMoment('2027-01-11', '02:00', tz), tz, 4)).toBe('2027-01-10');
    expect(appDayIn(zonedMoment('2027-01-11', '05:00', tz), tz, 4)).toBe('2027-01-11');
  });

  it('places an alert before the rollover on the next calendar date', () => {
    const tz = 'America/Regina';
    expect(alertMoment('2027-01-10', '23:30', 4, tz)).toBe(zonedMoment('2027-01-10', '23:30', tz));
    expect(alertMoment('2027-01-10', '01:00', 4, tz)).toBe(zonedMoment('2027-01-11', '01:00', tz));
  });
});

describe('nextAlert', () => {
  const tz = 'America/Regina';
  const at = (day: string, hhmm: string) => zonedMoment(day, hhmm, tz);
  const spec = (over: Partial<AlertSpec>): AlertSpec => ({
    alerts: [], timeZone: tz, rolloverHour: 4, settled: [], ...over,
  });
  const daily = (hhmm: string) => ({ at: hhmm, title: 't', body: 'b' });

  it('finds the next daily time, today or tomorrow', () => {
    const s = spec({ alerts: [daily('18:00')] });
    expect(nextAlert(s, at('2027-01-10', '12:00'))).toEqual(
      { at: at('2027-01-10', '18:00'), index: 0, appDay: '2027-01-10' });
    expect(nextAlert(s, at('2027-01-10', '18:00'))?.appDay, 'strictly after').toBe('2027-01-11');
  });

  it('skips settled days and days the task is not owed', () => {
    const now = at('2027-01-10', '12:00'); // a Sunday
    expect(nextAlert(spec({ alerts: [daily('18:00')], settled: ['2027-01-10'] }), now)?.appDay)
      .toBe('2027-01-11');
    expect(nextAlert(spec({ alerts: [daily('18:00')], days: [3] }), now)?.appDay).toBe('2027-01-13');
    expect(nextAlert(spec({ alerts: [daily('18:00')], days: [] }), now)).toBeNull();
  });

  it('picks the earliest of several alerts and reports which', () => {
    const s = spec({ alerts: [daily('21:00'), daily('17:00')] });
    expect(nextAlert(s, at('2027-01-10', '12:00'))).toMatchObject({ index: 1, at: at('2027-01-10', '17:00') });
    expect(nextAlert(s, at('2027-01-10', '17:00'))).toMatchObject({ index: 0, at: at('2027-01-10', '21:00') });
  });

  it('keeps a late-night alert on the app-day it belongs to', () => {
    const s = spec({ alerts: [daily('00:30')] });
    expect(nextAlert(s, at('2027-01-10', '23:00'))).toEqual(
      { at: at('2027-01-11', '00:30'), index: 0, appDay: '2027-01-10' });
    expect(nextAlert({ ...s, settled: ['2027-01-10'] }, at('2027-01-10', '23:00'))?.appDay)
      .toBe('2027-01-11');
  });

  it('fires a dated alert once, and never after its moment', () => {
    const s = spec({ alerts: [{ at: '17:00', on: '2027-01-15', title: 't', body: 'b' }] });
    expect(nextAlert(s, at('2027-01-10', '12:00'))?.at).toBe(at('2027-01-15', '17:00'));
    expect(nextAlert(s, at('2027-01-15', '17:00'))).toBeNull();
    expect(nextAlert({ ...s, settled: ['2027-01-15'] }, at('2027-01-10', '12:00'))).toBeNull();
  });

  it('stays quiet until a snooze ends', () => {
    const s = spec({ alerts: [daily('18:00')], quietUntil: at('2027-01-11', '04:00') });
    expect(nextAlert(s, at('2027-01-10', '12:00'))?.appDay).toBe('2027-01-11');
  });
});
