/**
 * The alarm Worker runs on Cloudflare, not here — but it is plain JavaScript,
 * and the parts that were wrong were wrong about the RUNTIME'S API rather than
 * about logic. So the fake below deliberately mimics Durable Object storage
 * faithfully (notably: get(keys[]) answers with a Map, not an object). Both
 * bugs this file now guards against were silent — the alarm fired on time and
 * did nothing, with no error anywhere to explain it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { zonedMoment } from './alertSchedule';
// @ts-expect-error — plain .js Worker module without type declarations
import { TaskAlert as RawTaskAlert, TimeboxAlarm as RawTimeboxAlarm } from '../../../tools/alarm-worker/worker.js';

/** The Worker is untyped JS, so state its contract here and hold it to that. */
interface AlarmObject {
  env: unknown;
  fetch(request: Request): Promise<Response>;
  alarm(): Promise<void>;
  sendPush(subscription: unknown, payload: { title?: string; body?: string }): Promise<void>;
}
const TimeboxAlarm = RawTimeboxAlarm as new (ctx: unknown, env: unknown) => AlarmObject;

/** Storage that behaves like the real thing in the ways that bit us. */
function fakeCtx() {
  const map = new Map<string, unknown>();
  let alarmAt: number | null = null;
  return {
    storage: {
      put: async (entries: Record<string, unknown>) => {
        for (const [k, v] of Object.entries(entries)) map.set(k, v);
      },
      // The real API returns a Map for an array of keys.
      get: async (keys: string[]) => new Map(keys.map((k) => [k, map.get(k)])),
      deleteAll: async () => void map.clear(),
      setAlarm: async (at: number) => void (alarmAt = at),
      deleteAlarm: async () => void (alarmAt = null),
    },
    peek: () => ({ map, alarmAt }),
  };
}

const ENV = { VAPID_PUBLIC_KEY: 'pub', VAPID_PRIVATE_KEY: 'priv' };
const SUB = { endpoint: 'https://push.example/abc', keys: { p256dh: 'x', auth: 'y' } };

/** A subclass that records the send instead of reaching for the push library. */
function armed(ctx: ReturnType<typeof fakeCtx>) {
  const sent: Array<{ subscription: unknown; title?: string; body?: string }> = [];
  class Testable extends TimeboxAlarm {
    async sendPush(subscription: unknown, payload: { title?: string; body?: string }) {
      sent.push({ subscription, ...payload });
    }
  }
  return { obj: new Testable(ctx, ENV), sent };
}

const post = (body: unknown) => new Request('https://alarm/', {
  method: 'POST', body: JSON.stringify(body),
});

describe('TimeboxAlarm', () => {
  it('keeps env — the VAPID keys live there', () => {
    // An earlier draft took only the state, so every alarm fired and then
    // failed to send with nothing to explain why.
    const obj = new TimeboxAlarm(fakeCtx(), ENV);
    expect(obj.env).toBe(ENV);
  });

  it('schedules, then sends exactly what was stored when the alarm fires', async () => {
    const ctx = fakeCtx();
    const { obj, sent } = armed(ctx);
    await obj.fetch(post({ action: 'set', at: 1_800_000_060_000, subscription: SUB, title: 'T', body: 'B' }));
    expect(ctx.peek().alarmAt).toBe(1_800_000_060_000);

    await obj.alarm();
    expect(sent).toEqual([{ subscription: SUB, title: 'T', body: 'B' }]);
  });

  it('clears its storage after a successful send', async () => {
    const ctx = fakeCtx();
    const { obj } = armed(ctx);
    await obj.fetch(post({ action: 'set', at: 1, subscription: SUB, title: 'T', body: 'B' }));
    await obj.alarm();
    expect(ctx.peek().map.size).toBe(0);
  });

  it('a cancelled box sends nothing, even if a late alarm still lands', async () => {
    const ctx = fakeCtx();
    const { obj, sent } = armed(ctx);
    await obj.fetch(post({ action: 'set', at: 1, subscription: SUB, title: 'T', body: 'B' }));
    await obj.fetch(post({ action: 'cancel' }));
    expect(ctx.peek().alarmAt).toBeNull();

    await obj.alarm();
    expect(sent).toEqual([]);
  });

  it('moving a box overwrites the alarm rather than adding one', async () => {
    const ctx = fakeCtx();
    const { obj, sent } = armed(ctx);
    await obj.fetch(post({ action: 'set', at: 100, subscription: SUB, title: 'T', body: 'first' }));
    await obj.fetch(post({ action: 'set', at: 999, subscription: SUB, title: 'T', body: 'second' }));
    expect(ctx.peek().alarmAt).toBe(999);

    await obj.alarm();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toBe('second');
  });

  it('refuses a schedule with no time or no subscription', async () => {
    const { obj } = armed(fakeCtx());
    expect((await obj.fetch(post({ action: 'set', subscription: SUB }))).status).toBe(400);
    expect((await obj.fetch(post({ action: 'set', at: 1 }))).status).toBe(400);
  });
});

describe('alarm retries (2026-08-22: "I got two pushes, one soon after the other")', () => {
  it('a send that dies mid-flight is never repeated — one alarm, one push', async () => {
    // Durable Object alarms RETRY on throw, and a send that fails after the
    // push service already accepted it looks exactly like one that failed
    // before. Retrying that is a duplicate notification; the box only
    // finishes once, so at-most-once wins over at-least-once here.
    const ctx = fakeCtx();
    const sent: unknown[] = [];
    class Flaky extends TimeboxAlarm {
      async sendPush(subscription: unknown) {
        sent.push(subscription);
        throw new Error('connection reset while reading the response');
      }
    }
    const obj = new Flaky(ctx, ENV);
    await obj.fetch(post({ action: 'set', at: 1000, subscription: SUB, title: 'T', body: 'B' }));

    await expect(obj.alarm()).rejects.toThrow(); // the throw reaches the runtime…
    await obj.alarm();                           // …which retries
    expect(sent, 'the unknown outcome is not retried').toHaveLength(1);
  });

  it('a push the service REJECTED does retry — that one certainly never landed', async () => {
    const ctx = fakeCtx();
    const sent: unknown[] = [];
    let failFirst = true;
    class Rejecting extends TimeboxAlarm {
      async sendPush(subscription: unknown) {
        sent.push(subscription);
        if (failFirst) {
          failFirst = false;
          const err = new Error('push rejected: 500') as Error & { rejected?: boolean };
          err.rejected = true; // the push service answered, and said no
          throw err;
        }
      }
    }
    const obj = new Rejecting(ctx, ENV);
    await obj.fetch(post({ action: 'set', at: 1000, subscription: SUB, title: 'T', body: 'B' }));
    await expect(obj.alarm()).rejects.toThrow();
    await obj.alarm();
    expect(sent, 'a known rejection is worth another go').toHaveLength(2);
  });
});

describe('TaskAlert', () => {
  interface AlertObject {
    fetch(request: Request): Promise<Response>;
    alarm(): Promise<void>;
  }
  const TaskAlert = RawTaskAlert as new (ctx: unknown, env: unknown) => AlertObject;
  const tz = 'America/Regina';
  const at = (day: string, hhmm: string) => zonedMoment(day, hhmm, tz);
  const SUB2 = { endpoint: 'https://push.example/phone', keys: { p256dh: 'x', auth: 'y' } };
  const spec = (over: Record<string, unknown> = {}) => ({
    alerts: [{ at: '18:00', title: 'T', body: 'B' }],
    timeZone: tz, rolloverHour: 4, settled: [], ...over,
  });

  /** An alert object whose pushes are recorded, answering with `status`. */
  function alertObject(status = 201) {
    const ctx = fakeCtx();
    const sent: Array<{ endpoint: string; title?: string; tag?: string }> = [];
    class Testable extends TaskAlert {
      async sendPush(subscription: { endpoint: string }, payload: { title?: string; tag?: string }) {
        sent.push({ endpoint: subscription.endpoint, title: payload.title, tag: payload.tag });
        return status;
      }
    }
    return { ctx, sent, obj: new Testable(ctx, ENV) };
  }
  /** Run the alarm the way the runtime does: at its armed moment. */
  async function fire(ctx: ReturnType<typeof fakeCtx>, obj: AlertObject) {
    vi.setSystemTime(ctx.peek().alarmAt!);
    await obj.alarm();
  }

  afterEach(() => vi.useRealTimers());

  it('fires daily, re-arming itself for the next day', async () => {
    vi.useFakeTimers({ now: at('2027-01-10', '12:00') });
    const { ctx, sent, obj } = alertObject();
    await obj.fetch(post({ action: 'put', taskId: 'T1', spec: spec(), subscription: SUB }));
    expect(ctx.peek().alarmAt).toBe(at('2027-01-10', '18:00'));

    await fire(ctx, obj);
    // The tag is per task, so two tasks' unread alerts don't replace each other.
    expect(sent).toEqual([{ endpoint: SUB.endpoint, title: 'T', tag: 'task-alert-T1' }]);
    expect(ctx.peek().alarmAt, 'tomorrow, with no app involved').toBe(at('2027-01-11', '18:00'));
  });

  it('sends to every device that signed up', async () => {
    vi.useFakeTimers({ now: at('2027-01-10', '12:00') });
    const { ctx, sent, obj } = alertObject();
    await obj.fetch(post({ action: 'put', spec: spec(), subscription: SUB }));
    await obj.fetch(post({ action: 'put', spec: spec(), subscription: SUB2 }));
    await fire(ctx, obj);
    expect(sent.map((s) => s.endpoint).sort()).toEqual([SUB2.endpoint, SUB.endpoint].sort());
  });

  it('skips a settled day, and a late device cannot un-settle it', async () => {
    vi.useFakeTimers({ now: at('2027-01-10', '12:00') });
    const { ctx, sent, obj } = alertObject();
    await obj.fetch(post({ action: 'put', spec: spec({ settled: ['2027-01-10'] }), subscription: SUB }));
    await obj.fetch(post({ action: 'put', spec: spec({ settled: [] }), subscription: SUB2 }));
    expect(ctx.peek().alarmAt).toBe(at('2027-01-11', '18:00'));
    await fire(ctx, obj);
    expect(sent).toHaveLength(2); // the 11th, to both devices
  });

  it('stays silent if the day is settled after the alarm was armed', async () => {
    vi.useFakeTimers({ now: at('2027-01-10', '12:00') });
    const { ctx, sent, obj } = alertObject();
    await obj.fetch(post({ action: 'put', spec: spec(), subscription: SUB }));
    const armedAt = ctx.peek().alarmAt;
    // The settle re-arms to tomorrow; an alarm already in flight must still hold its tongue.
    await obj.fetch(post({ action: 'put', spec: spec({ settled: ['2027-01-10'] }) }));
    ctx.peek().map.set('armed', { at: armedAt, index: 0, appDay: '2027-01-10' });
    await fire(ctx, obj);
    expect(sent).toEqual([]);
  });

  it('fires a one-time alert once, then disarms', async () => {
    vi.useFakeTimers({ now: at('2027-01-10', '12:00') });
    const { ctx, sent, obj } = alertObject();
    await obj.fetch(post({ taskId: 'T2',
      action: 'put', subscription: SUB,
      spec: spec({ alerts: [{ at: '17:00', on: '2027-01-15', title: 'Concert', body: 'B' }] }),
    }));
    await fire(ctx, obj);
    expect(sent).toEqual([{ endpoint: SUB.endpoint, title: 'Concert', tag: 'task-alert-T2' }]);
    expect(ctx.peek().alarmAt).toBeNull();
  });

  it('never repeats an alert when the runtime retries the alarm', async () => {
    vi.useFakeTimers({ now: at('2027-01-10', '12:00') });
    const { ctx, sent, obj } = alertObject();
    await obj.fetch(post({ action: 'put', spec: spec(), subscription: SUB }));
    const armed = ctx.peek().map.get('armed');
    await fire(ctx, obj);
    ctx.peek().map.set('armed', armed); // as if the re-arm never landed
    await obj.alarm();
    expect(sent).toHaveLength(1);
  });

  it('drops a device the push service says is gone', async () => {
    vi.useFakeTimers({ now: at('2027-01-10', '12:00') });
    const { ctx, obj } = alertObject(410);
    await obj.fetch(post({ action: 'put', spec: spec(), subscription: SUB }));
    await fire(ctx, obj);
    expect(ctx.peek().map.get('subscriptions')).toEqual({});
  });

  it('forgets everything on remove', async () => {
    vi.useFakeTimers({ now: at('2027-01-10', '12:00') });
    const { ctx, obj } = alertObject();
    await obj.fetch(post({ action: 'put', spec: spec(), subscription: SUB }));
    await obj.fetch(post({ action: 'remove' }));
    expect(ctx.peek().alarmAt).toBeNull();
    expect(ctx.peek().map.size).toBe(0);
  });
});
