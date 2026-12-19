/**
 * Keeps the alarm Worker's task alerts in step with the tasks, by sending the
 * taskAlerts.ts diff. Rides the same sweep as the timebox alarms and shares
 * their failure posture: a failed request backs off, refused credentials stop
 * all traffic until they change, and no device sends more than a handful of
 * requests a minute. Without a configured Worker it does nothing.
 */
import { alertPlan, afterFailure, type AlertRecord } from '../domain/taskAlerts';
import { lockedListIds } from '../domain/lock';
import { appDayKey } from '../domain/time';
import type { List, Settings, Task } from '../domain/types';

/**
 * What this device last sent per task. Persisted, so a reload can still
 * remove what an earlier session put. Task ids and spec keys only; a key
 * holds notification text, which never names a locked list's task.
 */
const STORAGE_KEY = 'oc-task-alerts-told';
const told = new Map<string, AlertRecord>();
let hydrated = false;

function hydrate(): void {
  if (hydrated) return;
  hydrated = true;
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
    if (!raw) return;
    for (const [id, r] of Object.entries(JSON.parse(raw) as Record<string, AlertRecord>)) {
      if (r && typeof r === 'object' && (typeof r.key === 'string' || r.key === null)) told.set(id, r);
    }
  } catch { /* unreadable: start from nothing, and the diff re-sends */ }
}

function flush(): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(told)));
  } catch { /* storage full or blocked */ }
}

/** Refused credentials: nothing more is sent until the URL or secret changes. */
let refusal: { url: string; secret: string } | null = null;

/** A per-minute cap on requests, whatever else goes wrong. */
const SENDS_PER_MINUTE = 30;
let sendMoments: number[] = [];
function underCap(now: number): boolean {
  sendMoments = sendMoments.filter((t) => now - t < 60_000);
  return sendMoments.length < SENDS_PER_MINUTE;
}

/** Cached once found, never cached as missing: a cold start can ask too early. */
let subscription: PushSubscription | null = null;
async function pushSubscription(): Promise<PushSubscription | null> {
  if (subscription) return subscription;
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    subscription = (await reg?.pushManager.getSubscription()) ?? null;
  } catch {
    subscription = null;
  }
  return subscription;
}

/**
 * One sweep: send whatever the diff says the Worker is missing.
 *
 * @param tasks Every task.
 * @param lists Every list, for the locked-list rule.
 * @param settings Holds the Worker URL, its secret and the rollover hour.
 * @param now The clock.
 * @param send The fetch to use; tests substitute it.
 */
export async function syncTaskAlerts(
  tasks: Task[], lists: List[], settings: Settings, now = Date.now(), send: typeof fetch = fetch,
): Promise<void> {
  const url = settings.alarmWorkerUrl?.trim();
  const secret = settings.alarmWorkerSecret;
  if (!url || !secret) return;
  if (refusal && refusal.url === url && refusal.secret === secret) return;
  refusal = null;

  hydrate();
  // Cheap gate before any async work: most libraries have no alerts at all.
  if (!tasks.some((t) => t.alerts !== undefined) && ![...told.values()].some((r) => r.key !== null)) return;

  const sub = await pushSubscription();
  const plan = alertPlan(tasks, told, {
    today: appDayKey(new Date(now), settings.rolloverHour),
    now,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    rolloverHour: settings.rolloverHour,
    lockedListIds: lockedListIds(lists, false),
  }, sub?.endpoint ?? null);
  if (plan.put.length === 0 && plan.remove.length === 0) return;

  const post = (body: unknown) => send(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${secret}` },
    // This may be the page's last act before the phone suspends it.
    keepalive: true,
    body: JSON.stringify(body),
  });
  /** Record an answer; true when the credentials are refused and the sweep must stop. */
  const settle = (taskId: string, ok: boolean, key: string | null, status?: number): boolean => {
    told.set(taskId, ok ? { key, confirmed: true } : afterFailure(told.get(taskId), now, status));
    flush();
    if (status === 401 || status === 403) {
      refusal = { url, secret };
      return true;
    }
    return false;
  };

  // Removes first: taking back an alert matters more than setting one, and a
  // failed put must never hold up a remove.
  for (const taskId of plan.remove) {
    if (!underCap(now)) return;
    sendMoments.push(now);
    try {
      const res = await post({ kind: 'alert', taskId, action: 'remove' });
      if (settle(taskId, res.ok, null, res.ok ? undefined : res.status)) return;
    } catch {
      settle(taskId, false, null);
    }
  }
  for (const p of plan.put) {
    if (!underCap(now)) return;
    sendMoments.push(now);
    try {
      const res = await post({
        kind: 'alert', taskId: p.taskId, action: 'put', spec: p.spec,
        ...(sub ? { subscription: sub.toJSON() } : {}),
      });
      if (settle(p.taskId, res.ok, p.key, res.ok ? undefined : res.status)) return;
    } catch {
      settle(p.taskId, false, p.key);
    }
  }
}

/** Test seam. `keepStorage` simulates a reload: memory gone, device ledger kept. */
export function resetTaskAlertLedger(keepStorage = false): void {
  told.clear();
  hydrated = false;
  subscription = null;
  refusal = null;
  sendMoments = [];
  if (!keepStorage) {
    try {
      if (typeof localStorage !== 'undefined') localStorage.removeItem(STORAGE_KEY);
    } catch { /* nothing to forget */ }
  }
}
