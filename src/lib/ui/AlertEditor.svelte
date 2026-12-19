<!--
  "Alert if not done by": up to MAX_ALERTS rows per task, each a time that
  repeats daily or fires once on a date, with an optional message. Every edit
  saves at once; the alert sync (state/taskAlertPush) carries it to the Worker.
-->
<script lang="ts">
  import { app } from '../state/app.svelte';
  import { ALERT_PRESETS } from '../domain/taskAlerts';
  import { appDayKey } from '../domain/time';
  import { MAX_ALERTS, type Task, type TaskAlert } from '../domain/types';

  let { task }: { task: Task } = $props();

  const alerts = $derived(task.alerts ?? []);

  /**
   * Save a new alert list as plain objects. An emptied list is stored as []
   * rather than removed: it tells every device to take back what the Worker holds.
   */
  function save(next: TaskAlert[]): void {
    void app.patchTask(task.id, {
      alerts: next.map((a) => ({
        at: a.at,
        ...(a.on ? { on: a.on } : {}),
        ...(a.text?.trim() ? { text: a.text.trim() } : {}),
      })),
    });
  }

  function update(i: number, patch: Partial<TaskAlert>): void {
    save(alerts.map((a, j) => (j === i ? { ...a, ...patch } : a)));
  }

  function add(): void {
    save([...alerts, { at: '18:00' }]);
    // Without a Worker the open app raises the alert itself, which needs
    // permission; this tap is the gesture a browser requires to ask.
    try {
      if (workerless && 'Notification' in window && Notification.permission === 'default') {
        void Notification.requestPermission();
      }
    } catch { /* no notifications on this browser */ }
  }

  /** "Once" starts on the task's deadline when it has one, else today. */
  function makeOnce(i: number): void {
    update(i, { on: task.deadline ?? appDayKey(new Date(), app.state.settings.rolloverHour) });
  }

  const workerless = $derived(!app.state.settings.alarmWorkerUrl?.trim());
</script>

<div class="alerts" data-testid="task-alerts">
  {#each alerts as alert, i (i)}
    <div class="alert-row" data-testid="alert-row-{i}">
      <input type="time" data-testid="alert-time-{i}" value={alert.at}
        onchange={(e) => { if (e.currentTarget.value) update(i, { at: e.currentTarget.value }); }} />
      <button class="mode" data-testid="alert-mode-{i}"
        title={alert.on ? 'fires once, on this date' : 'fires every day it is still open'}
        onclick={() => (alert.on ? update(i, { on: undefined }) : makeOnce(i))}>
        {alert.on ? 'once' : 'daily'}
      </button>
      {#if alert.on}
        <input type="date" data-testid="alert-date-{i}" value={alert.on}
          onchange={(e) => { if (e.currentTarget.value) update(i, { on: e.currentTarget.value }); }} />
      {/if}
      <input class="text" type="text" data-testid="alert-text-{i}" placeholder="message (optional)"
        value={alert.text ?? ''} onchange={(e) => update(i, { text: e.currentTarget.value })} />
      <select data-testid="alert-preset-{i}" aria-label="use a ready-made message" value=""
        onchange={(e) => { if (e.currentTarget.value) update(i, { text: e.currentTarget.value }); e.currentTarget.value = ''; }}>
        <option value="">presets</option>
        {#each ALERT_PRESETS as preset (preset)}
          <option value={preset}>{preset.replace('{task}', task.name.trim() || 'this')}</option>
        {/each}
      </select>
      <button class="remove" data-testid="alert-remove-{i}" aria-label="remove this alert"
        onclick={() => save(alerts.filter((_, j) => j !== i))}>✕</button>
    </div>
  {/each}
  {#if alerts.length < MAX_ALERTS}
    <button class="add" data-testid="alert-add" onclick={add}>
      {alerts.length === 0 ? '⏰ alert me if not done by…' : '+ another alert'}
    </button>
  {/if}
  {#if alerts.length > 0 && workerless}
    <p class="hint" data-testid="alert-workerless">without the alarm Worker (Settings), alerts only show while the app is open</p>
  {/if}
</div>

<style>
  .alerts { display: flex; flex-direction: column; gap: 6px; }
  .alert-row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .alert-row input, .alert-row select {
    background: var(--bg2); border: 1px solid var(--line); border-radius: 6px;
    color: var(--text); padding: 6px 8px; font-size: 0.85rem; outline: none; color-scheme: dark;
  }
  .alert-row .text { flex: 1 1 10rem; min-width: 0; }
  .mode, .remove, .add {
    background: none; border: 1px solid var(--line); border-radius: 6px; cursor: pointer;
    color: var(--dim); font-family: var(--font-mono); font-size: 0.75rem; padding: 6px 8px;
  }
  .mode { color: var(--acc-cyan); }
  .add { border-style: dashed; text-align: left; padding: 8px; }
  @media (hover: hover) {
    .mode:hover, .remove:hover, .add:hover { color: var(--acc-cyan); border-color: var(--acc-cyan); }
  }
  .hint { margin: 0; color: var(--dim); font-family: var(--font-mono); font-size: 0.7rem; }
</style>
