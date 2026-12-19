/**
 * The alarm scheduler: the one always-on piece this app has.
 *
 * WHY IT EXISTS. A timebox needs a notification at an exact future moment,
 * and nothing in the app can promise that — iOS suspends the page, and the
 * service worker only runs when a push arrives. Something reachable has to
 * hold the appointment. Measured 2026-08-05: a web push reaches a locked,
 * pocketed iPhone in ~0.9s, so a server that fires on time is a real timer.
 *
 * WHY IT IS ALLOWED TO EXIST, given this project's "no hosting" rule: the app
 * must work completely without it. Unconfigured or unreachable, timeboxes
 * behave exactly as they always have — the countdown runs, the alarm fires
 * while the app is open, and the watcher catches up on return. This only ever
 * ADDS the case the app cannot cover itself.
 *
 * Deploy: see README.md in this directory.
 */

import { appDayIn, nextAlert, shiftDayKey } from '../../src/lib/domain/alertSchedule.ts';

/**
 * Send one web push.
 *
 * @param env Worker environment holding the VAPID keys.
 * @param subscription The browser's push subscription.
 * @param payload What the app's service worker shows: title, body and tag.
 * @returns The push service's response.
 */
async function deliver(env, subscription, payload) {
  // Imported here rather than at module scope so this file can be loaded by
  // the app's test suite without the Worker's own dependencies present.
  // Wrangler bundles dynamic imports fine.
  const { buildPushPayload } = await import('@block65/webcrypto-web-push');
  const init = await buildPushPayload(
    { data: JSON.stringify(payload), options: { ttl: 300, urgency: 'high' } },
    subscription,
    {
      subject: 'mailto:ben@noodlecake.com',
      publicKey: env.VAPID_PUBLIC_KEY,
      privateKey: env.VAPID_PRIVATE_KEY,
    },
  );
  return fetch(subscription.endpoint, init);
}

/** One Durable Object per scheduled alarm, named by the task id. */
export class TimeboxAlarm {
  /**
   * Both arguments matter. An earlier draft took only the state and lost
   * `env`, which is where the VAPID keys live — every alarm would have fired
   * and then failed to send, with nothing in the app to explain why.
   */
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request) {
    const { action, at, subscription, title, body } = await request.json();

    if (action === 'cancel') {
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      return new Response('cancelled');
    }

    if (typeof at !== 'number' || !subscription) {
      return new Response('at and subscription required', { status: 400 });
    }

    // setAlarm OVERWRITES any existing alarm on this object, which is exactly
    // what a moved timebox wants — no cancel-then-reschedule dance, and no
    // window where the old alarm could still fire.
    await this.ctx.storage.put({ subscription, title, body });
    await this.ctx.storage.setAlarm(at);
    return new Response('scheduled');
  }

  async alarm() {
    /*
      get(keys[]) answers with a MAP, not an object. Destructuring it the way
      you would an object yields undefined for everything, so this method would
      have found no subscription and returned quietly — the alarm firing
      correctly, on time, and doing nothing, with no error anywhere to say so.
    */
    const stored = await this.ctx.storage.get(['subscription', 'title', 'body', 'attempted']);
    const subscription = stored.get('subscription');
    if (!subscription) return; // cancelled and emptied; a late alarm is not an error

    /*
      Alarms RETRY on throw, and an attempt that died mid-flight cannot tell
      you whether the push service already accepted it — so retrying one is
      how a single finished timebox announces itself twice (reported
      2026-08-22, two pushes seconds apart). A box finishes once, and the
      in-app watcher still announces it on return, so at-most-once beats
      at-least-once here: an attempt of unknown outcome is never repeated.

      Marked BEFORE the send, because the whole point is to survive an
      attempt that never comes back to write anything.
    */
    if (stored.get('attempted')) {
      await this.ctx.storage.deleteAll();
      return;
    }
    await this.ctx.storage.put({ attempted: true });

    try {
      await this.sendPush(subscription, {
        title: stored.get('title'),
        body: stored.get('body'),
      });
    } catch (err) {
      // A REJECTION is different: the service answered, so that push
      // certainly never landed and a retry cannot duplicate it.
      if (err && err.rejected) await this.ctx.storage.put({ attempted: false });
      throw err;
    }
    await this.ctx.storage.deleteAll();
  }

  /** A method so tests can substitute it without touching the push library. */
  async sendPush(subscription, { title, body }) {
    const res = await deliver(this.env, subscription, { title, body, tag: 'timebox' });
    // Throwing lets the Durable Object's own retry take over; swallowing it
    // would drop the alarm silently, which is the failure mode this whole
    // feature exists to avoid.
    if (!res.ok && res.status !== 410) {
      // Flagged as a definite rejection so alarm() knows a retry is safe —
      // an exception thrown anywhere else has an unknowable outcome.
      const err = new Error(`push rejected: ${res.status}`);
      err.rejected = true;
      throw err;
    }
  }
}

/** App-days of settled history kept; older ones can no longer matter. */
const SETTLED_KEEP_DAYS = 14;

/**
 * One Durable Object per task with alerts, named by the task id: "tell me if
 * this isn't done by then". Unlike a timebox it repeats, so it re-arms itself
 * after every firing and keeps going on days the app is never opened. Any
 * device can settle a day or remove the task's alerts without knowing who set
 * them, and every device that has signed up hears the push.
 */
export class TaskAlert {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  /**
   * `put`: replace the alert spec (see AlertSpec in alertSchedule.ts), merge in
   * the settled days and the caller's subscription, and arm the next alert.
   * `remove`: forget everything.
   */
  async fetch(request) {
    const { action, spec, subscription, taskId } = await request.json();

    if (action === 'remove') {
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      return new Response('removed');
    }
    if (action !== 'put' || !spec || !Array.isArray(spec.alerts) || !spec.timeZone) {
      return new Response('put needs a spec', { status: 400 });
    }

    const stored = await this.ctx.storage.get(['spec', 'subscriptions']);
    const prior = stored.get('spec');
    const now = Date.now();
    // Settled days only accumulate: a device that hasn't synced yet must not
    // un-settle a day another device has already finished.
    const oldest = shiftDayKey(appDayIn(now, spec.timeZone, spec.rolloverHour), -SETTLED_KEEP_DAYS);
    const settled = [...new Set([...(prior?.settled ?? []), ...(spec.settled ?? [])])]
      .filter((day) => day >= oldest);
    const subscriptions = { ...(stored.get('subscriptions') ?? {}) };
    if (subscription?.endpoint) subscriptions[subscription.endpoint] = subscription;

    const next = { ...spec, settled };
    // One notification tag per task: a shared tag would let one task's unread
    // alert silently replace another's.
    await this.ctx.storage.put({ spec: next, subscriptions, tag: `task-alert-${taskId}` });
    await this.arm(next, now);
    return new Response('stored');
  }

  /**
   * Point the object's single alarm at the next alert after `after`, or clear it.
   *
   * @param spec The stored spec.
   * @param after Only alerts later than this moment count.
   */
  async arm(spec, after) {
    const upcoming = nextAlert(spec, after);
    if (upcoming) {
      await this.ctx.storage.put({ armed: upcoming });
      await this.ctx.storage.setAlarm(upcoming.at);
    } else {
      await this.ctx.storage.put({ armed: null });
      await this.ctx.storage.deleteAlarm();
    }
  }

  async alarm() {
    const stored = await this.ctx.storage.get(['spec', 'subscriptions', 'armed', 'firedAt', 'tag']);
    const spec = stored.get('spec');
    const armed = stored.get('armed');
    if (!spec || !armed) return; // removed while the alarm was in flight

    // At most once per alert, as for timeboxes: an attempt whose outcome is
    // unknown is never repeated, so a retried alarm only re-arms.
    if (stored.get('firedAt') !== armed.at) {
      await this.ctx.storage.put({ firedAt: armed.at });
      const alert = spec.alerts[armed.index];
      // Settled or snoozed since the alarm was set: skip this one quietly.
      const due = alert && !spec.settled.includes(armed.appDay) && armed.at >= (spec.quietUntil ?? 0);
      if (due) await this.sendToAll(stored.get('subscriptions') ?? {}, { ...alert, tag: stored.get('tag') });
    }
    await this.arm(spec, armed.at);
  }

  /**
   * Push one alert to every subscribed device, dropping subscriptions the push
   * service says are gone. A failure for one device never stops the others.
   *
   * @param subscriptions Subscriptions keyed by endpoint.
   * @param alert The alert's title, body and notification tag.
   */
  async sendToAll(subscriptions, alert) {
    const gone = [];
    for (const [endpoint, subscription] of Object.entries(subscriptions)) {
      try {
        const status = await this.sendPush(subscription, { title: alert.title, body: alert.body, tag: alert.tag });
        if (status === 404 || status === 410) gone.push(endpoint);
      } catch {
        // Unknown outcome: never retried, as above.
      }
    }
    if (gone.length > 0) {
      const kept = { ...subscriptions };
      for (const endpoint of gone) delete kept[endpoint];
      await this.ctx.storage.put({ subscriptions: kept });
    }
  }

  /**
   * A method so tests can substitute it without touching the push library.
   *
   * @returns The push service's status code.
   */
  async sendPush(subscription, { title, body, tag }) {
    const res = await deliver(this.env, subscription, { title, body, tag: tag ?? 'task-alert' });
    return res.status;
  }
}

export default {
  async fetch(request, env) {
    if (request.method !== 'POST') return new Response('POST only', { status: 405 });

    // The endpoint is public, so a shared secret keeps strangers from firing
    // notifications at someone's phone. Low stakes, but free to prevent.
    if (request.headers.get('authorization') !== `Bearer ${env.ALARM_SECRET}`) {
      return new Response('nope', { status: 401 });
    }

    // clone() so the body is still readable by the Durable Object below.
    const { taskId, kind } = await request.clone().json();
    if (!taskId) return new Response('taskId required', { status: 400 });

    // Requests without a kind are timeboxes: older app builds send none.
    const namespace = kind === 'alert' ? env.TASK_ALERT : env.TIMEBOX_ALARM;
    return namespace.get(namespace.idFromName(taskId)).fetch(request);
  },
};
