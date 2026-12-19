import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resetTaskAlertLedger, syncTaskAlerts } from './taskAlertPush.svelte';
import { DEFAULT_SETTINGS, type Task } from '../domain/types';

const settings = { ...DEFAULT_SETTINGS, alarmWorkerUrl: 'https://alarm.example', alarmWorkerSecret: 's' };
const task = (over: Partial<Task> = {}): Task => ({
  id: 'T', listId: 'L', name: 'water plants', notes: '', priority: 'medium', tagIds: [],
  inProgress: false, createdAt: 0, updatedAt: 0, deleted: false, alerts: [{ at: '18:00' }], ...over,
});

/** A fetch that records each request body and answers with the next status. */
function fakeFetch(statuses: number[] = []) {
  const bodies: Array<Record<string, unknown>> = [];
  const send = (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return new Response(null, { status: statuses.shift() ?? 200 });
  }) as typeof fetch;
  return { send, bodies };
}

describe('syncTaskAlerts', () => {
  beforeEach(() => {
    // A device-local storage for the persisted ledger, and a push subscription.
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    const sub = { endpoint: 'https://push.example/x', keys: { p256dh: 'p', auth: 'a' } };
    vi.stubGlobal('navigator', {
      serviceWorker: {
        getRegistration: async () => ({
          pushManager: { getSubscription: async () => ({ endpoint: sub.endpoint, toJSON: () => sub }) },
        }),
      },
    });
    resetTaskAlertLedger();
  });

  it('does nothing without a configured Worker', async () => {
    const { send, bodies } = fakeFetch();
    await syncTaskAlerts([task()], [], DEFAULT_SETTINGS, 1_000, send);
    expect(bodies).toEqual([]);
  });

  it('puts a task once, then stays quiet until something changes', async () => {
    const { send, bodies } = fakeFetch();
    await syncTaskAlerts([task()], [], settings, 1_000, send);
    await syncTaskAlerts([task()], [], settings, 2_000, send);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({
      kind: 'alert', taskId: 'T', action: 'put', subscription: { endpoint: 'https://push.example/x' },
    });

    await syncTaskAlerts([task({ completedAt: 3_000 })], [], settings, 3_000, send);
    expect(bodies[1]).toEqual({ kind: 'alert', taskId: 'T', action: 'remove' });
    await syncTaskAlerts([task({ completedAt: 3_000 })], [], settings, 4_000, send);
    expect(bodies, 'a remove is sent once').toHaveLength(2);
  });

  it('remembers across a reload what it still has to take back', async () => {
    const { send, bodies } = fakeFetch();
    await syncTaskAlerts([task()], [], settings, 1_000, send);
    resetTaskAlertLedger(true);
    await syncTaskAlerts([], [], settings, 2_000, send);
    expect(bodies[1], 'the task is gone, but the ledger knew it was set')
      .toEqual({ kind: 'alert', taskId: 'T', action: 'remove' });
  });

  it('backs off after a failure, then retries', async () => {
    const { send, bodies } = fakeFetch([500]);
    await syncTaskAlerts([task()], [], settings, 1_000, send);
    await syncTaskAlerts([task()], [], settings, 2_000, send);
    expect(bodies, 'resting').toHaveLength(1);
    await syncTaskAlerts([task()], [], settings, 1_000 + 60_000, send);
    expect(bodies).toHaveLength(2);
  });

  it('stops talking to a Worker that refuses its credentials', async () => {
    const { send, bodies } = fakeFetch([401]);
    await syncTaskAlerts([task(), task({ id: 'U' })], [], settings, 1_000, send);
    await syncTaskAlerts([task(), task({ id: 'U' })], [], settings, 999_000, send);
    expect(bodies).toHaveLength(1);
  });
});
