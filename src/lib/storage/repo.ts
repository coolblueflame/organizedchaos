/**
 * Persistence gateway — the ONLY way the app touches IndexedDB.
 *
 * Invariants this layer owns (the future sync layer depends on them):
 * - every create stamps id/createdAt/updatedAt, every write re-stamps updatedAt
 * - deletes are tombstones (`deleted: true`), never physical removals
 * - reads via loadState() exclude tombstones
 */
import { nanoid } from 'nanoid';
import {
  DEFAULT_SETTINGS,
  type CurrentTaskRef, type List, type RecurrenceTemplate, type Settings,
  type Tag, type Task, type TaskDraft,
} from '../domain/types';
import type { DelightProgress, RemoteSnapshot } from '../sync/files';
import type { SyncConfig } from '../sync/githubClient';
import { mergeBurdenLedger, mergeDelight, supersedes } from '../sync/merge';
import type { BurdenLedger } from '../domain/stats';
import type { Table } from 'dexie';
import type { AppDb } from './db';

/** The parts of the stored delight blob the repo needs to see. */
interface StoredDelight {
  unlocks?: string[];
  storyStage?: number;
  trivia?: { correct: number; total: number };
  streakDays?: number;
  lastCompletionDay?: string;
  bestStreakDays?: number;
  unlockGrants?: Record<string, number>;
  unlockRevokes?: Record<string, number>;
  marks?: Record<string, number>;
  [key: string]: unknown;
}

/** The travelling half of the stored delight blob — the rest is device pacing. */
function storedToProgress(stored: StoredDelight): DelightProgress {
  return {
    unlocks: [...(stored.unlocks ?? [])],
    storyStage: stored.storyStage ?? 0,
    triviaCorrect: stored.trivia?.correct ?? 0,
    triviaTotal: stored.trivia?.total ?? 0,
    streakDays: stored.streakDays ?? 0,
    lastCompletionDay: stored.lastCompletionDay ?? '',
    bestStreakDays: Math.max(stored.bestStreakDays ?? 0, stored.streakDays ?? 0),
    // The ownership clocks must travel or a revocation would be undone by this
    // device's own next upload (uploads rebuild this object from scratch).
    ...(stored.unlockGrants && Object.keys(stored.unlockGrants).length
      ? { unlockGrants: { ...stored.unlockGrants } } : {}),
    ...(stored.unlockRevokes && Object.keys(stored.unlockRevokes).length
      ? { unlockRevokes: { ...stored.unlockRevokes } } : {}),
    ...(stored.marks && Object.keys(stored.marks).length ? { marks: { ...stored.marks } } : {}),
  };
}

export interface AppState {
  lists: List[];
  tasks: Task[];
  tags: Tag[];
  templates: RecurrenceTemplate[];
  currentTask: CurrentTaskRef | null;
  /** When currentTask last changed — the sync merge key for the singleton. 0 = never/legacy. */
  currentTaskUpdatedAt: number;
  settings: Settings;
  /** When settings last changed — sync merge key. 0 = never/legacy. */
  settingsUpdatedAt: number;
  /** The hand-ordered day queue (task ids, top first) — see domain/dayQueue. */
  queueIds: string[];
  /** When the queue last changed — sync merge key. 0 = never/legacy. */
  queueUpdatedAt: number;
}

/** kv rows wrap their payload with a stamp since Phase 6; legacy rows are bare payloads. */
type StampedKv<T> = { data: T; updatedAt: number };

function readStamped<T>(raw: unknown, isLegacy: (v: unknown) => boolean): { data: T | undefined; updatedAt: number } {
  if (raw === undefined || raw === null) return { data: raw as T | undefined, updatedAt: 0 };
  if (typeof raw === 'object' && 'data' in (raw as object) && 'updatedAt' in (raw as object)) {
    const s = raw as StampedKv<T>;
    return { data: s.data, updatedAt: s.updatedAt };
  }
  return isLegacy(raw) ? { data: raw as T, updatedAt: 0 } : { data: undefined, updatedAt: 0 };
}

/** Base fields for a new row. Date.now() (not an injected clock) so vi.setSystemTime works. */
function stamp(): { id: string; createdAt: number; updatedAt: number; editedAt: number; deleted: false } {
  const now = Date.now();
  return { id: nanoid(), createdAt: now, updatedAt: now, editedAt: now, deleted: false };
}

/**
 * The stamp for a row being changed: now, or a tick past what the row already
 * claims — whichever is later.
 *
 * `updatedAt` is the sync merge key, so a write that lowers it makes the change
 * lose to the copy it was meant to replace: the edit reverts on the next sync
 * and a delete comes back from the dead. Rows can hold a future stamp for
 * mundane reasons — a clock that was wrong, a device in another timezone, an
 * import that misread its source's epoch — and none of them should cost the
 * user the ability to edit or delete the row. Changing something must always
 * supersede what it changed.
 */
function nextStamp(current: number): number {
  return Math.max(Date.now(), current + 1);
}

export class Repo {
  constructor(private db: AppDb) {}

  /**
   * Writes still in flight for eagerly-created tasks, by id.
   *
   * createTaskEager returns the row BEFORE its put settles, which is what lets
   * the Enter-chain mount the next editor in the same tick as the keystroke.
   * The hazard is any follow-up write racing the insert: patchRow reads first,
   * finds nothing, and silently drops the patch — a typed name that vanishes
   * on reload. So every task write waits for that task's pending insert, and
   * the eager path stays invisible to everything downstream of it.
   */
  private pendingTaskPuts = new Map<string, Promise<unknown>>();

  /** Build + mirror-return a task NOW; persist in the background, serialized. */
  createTaskEager(draft: TaskDraft): Task {
    const row: Task = { ...stamp(), ...draft };
    const put = this.db.tasks.put(row)
      // Surfaced, not swallowed: a failed eager insert makes the task a ghost
      // (visible in the mirror, absent from disk, every follow-up patch a
      // silent no-op). Rare — quota pressure — but it must at least say so.
      .catch((err) => console.error('eager task insert failed — task will not persist', err))
      .finally(() => {
      if (this.pendingTaskPuts.get(row.id) === put) this.pendingTaskPuts.delete(row.id);
    });
    this.pendingTaskPuts.set(row.id, put);
    return row;
  }

  /** Resolves once the task's eager insert (if any) has reached the database. */
  async taskPersisted(id: string): Promise<void> {
    const pending = this.pendingTaskPuts.get(id);
    if (pending) await pending.catch(() => {});
  }

  async loadState(): Promise<AppState> {
    const [lists, tasks, tags, templates, currentRow, settingsRow, queueRow] = await Promise.all([
      this.db.lists.toArray(), this.db.tasks.toArray(), this.db.tags.toArray(),
      this.db.templates.toArray(), this.db.kv.get('currentTask'), this.db.kv.get('settings'),
      this.db.kv.get('dayQueue'),
    ]);
    const live = <T extends { deleted: boolean }>(rows: T[]) => rows.filter((r) => !r.deleted);
    const current = readStamped<CurrentTaskRef | null>(currentRow?.value, (v) =>
      v === null || (typeof v === 'object' && 'taskId' in (v as object)));
    const settings = readStamped<Partial<Settings>>(settingsRow?.value, (v) =>
      typeof v === 'object' && !('data' in (v as object)));
    const queue = readStamped<string[]>(queueRow?.value, Array.isArray);
    return {
      lists: live(lists), tasks: live(tasks), tags: live(tags), templates: live(templates),
      currentTask: current.data ?? null,
      currentTaskUpdatedAt: current.updatedAt,
      settings: { ...DEFAULT_SETTINGS, ...(settings.data ?? {}) },
      settingsUpdatedAt: settings.updatedAt,
      queueIds: queue.data ?? [],
      queueUpdatedAt: queue.updatedAt,
    };
  }

  /**
   * Task tombstones only — the mirror above keeps living rows, but the stats
   * breakdown has to NAME what was deleted this window, and a deletion's
   * whole point is that it left the mirror. Read on demand (panel open), not
   * kept in memory.
   */
  async deletedTasks(): Promise<Task[]> {
    return (await this.db.tasks.toArray()).filter((t) => t.deleted);
  }

  async createList(fields: { title: string; areaGroup?: string; generated?: boolean }): Promise<List> {
    const row: List = { ...stamp(), sortMode: 'priority', ...fields };
    await this.db.lists.put(row);
    return row;
  }

  /** A draft may bring its own id — the spawn sweep does, so that the same
   *  occurrence minted on two devices merges into one row. */
  async createTask(draft: TaskDraft & { id?: string }): Promise<Task> {
    const row: Task = { ...stamp(), ...draft };
    await this.db.tasks.put(row);
    return row;
  }

  async createTag(fields: { name: string; colorIndex: number }): Promise<Tag> {
    const row: Tag = { ...stamp(), ...fields };
    await this.db.tags.put(row);
    return row;
  }

  async createTemplate(
    fields: Omit<RecurrenceTemplate, 'id' | 'createdAt' | 'updatedAt' | 'deleted'>,
  ): Promise<RecurrenceTemplate> {
    const row: RecurrenceTemplate = { ...stamp(), ...fields };
    await this.db.templates.put(row);
    return row;
  }

  /**
   * Read-modify-put rather than Dexie's update(): put() replaces the whole object,
   * which is the only reliable way to CLEAR optional keys (e.g. nextSpawnAt:
   * undefined) — update() semantics around undefined vary.
   */
  private async patchRow<T extends { id: string; updatedAt: number }>(
    table: Table<T, string>,
    id: string,
    patch: Partial<T>,
  ): Promise<void> {
    // One rw transaction, not a bare get-then-put: a sync's replaceAll can
    // commit a newer merged row in the gap, and a patch built on the stale
    // read would erase that merge — with a stamp high enough to propagate the
    // erasure everywhere. Serializing against the same tables closes the gap.
    await this.db.transaction('rw', table, async () => {
      const row = await table.get(id);
      if (!row) return;
      // editedAt: the honest clock riding along with the clamped merge key —
      // it is what breaks the tie when two devices' nextStamp()s collide.
      await table.put({ ...row, ...patch, updatedAt: nextStamp(row.updatedAt), editedAt: Date.now() });
    });
  }

  async updateTask(id: string, patch: Partial<Task>): Promise<void> {
    await this.taskPersisted(id); // never read-modify-write past an in-flight insert
    return this.patchRow(this.db.tasks, id, patch);
  }
  updateList(id: string, patch: Partial<List>) { return this.patchRow(this.db.lists, id, patch); }
  updateTag(id: string, patch: Partial<Tag>) { return this.patchRow(this.db.tags, id, patch); }
  updateTemplate(id: string, patch: Partial<RecurrenceTemplate>) { return this.patchRow(this.db.templates, id, patch); }

  /**
   * Save a finished task together with what finishing it changes on its
   * recurrence rule.
   *
   * @param lesson The rule and its patch, when the task came from one.
   */
  async completeTask(
    id: string,
    patch: Partial<Task>,
    lesson?: { id: string; patch: Partial<RecurrenceTemplate> },
  ): Promise<void> {
    if (!lesson) return this.updateTask(id, patch);
    await this.taskPersisted(id);
    // One transaction: an app closed between two would keep a finished task
    // beside an unarmed rule, which the next open's heal reads as dormant and
    // brings back at the next rollover instead of when the interval says.
    await this.db.transaction('rw', this.db.tasks, this.db.templates, async () => {
      await this.patchRow(this.db.tasks, id, patch);
      await this.patchRow(this.db.templates, lesson.id, lesson.patch);
    });
  }

  /**
   * Arm a template's next spawn, but only while it has none — the decision
   * and the write happen in one transaction, so a value written in between
   * survives. Returns whether it wrote.
   *
   * The sweep's dormant-rule heal arms an unarmed "after done" rule to the
   * NEXT rollover, which is tomorrow. Completing a task arms the same field
   * to the rollover the completion earns, often today. Both read, both write,
   * and an unconditional heal landing second replaces today with tomorrow —
   * the rule silently skips a day. Deciding at write time is the same rule
   * patchRow follows for a sync's merged row, for the same reason.
   */
  async armTemplateIfUnarmed(id: string, at: number): Promise<boolean> {
    let wrote = false;
    await this.db.transaction('rw', this.db.templates, async () => {
      const row = await this.db.templates.get(id);
      if (!row || row.nextSpawnAt !== undefined) return;
      await this.db.templates.put({
        ...row, nextSpawnAt: at, updatedAt: nextStamp(row.updatedAt), editedAt: Date.now(),
      });
      wrote = true;
    });
    return wrote;
  }

  async softDelete(table: 'lists' | 'tasks' | 'tags' | 'templates', id: string): Promise<void> {
    // Switch narrows the table union — a computed this.db[table] can't type-check.
    switch (table) {
      case 'lists': return this.patchRow(this.db.lists, id, { deleted: true });
      case 'tasks':
        await this.taskPersisted(id); // a discard can chase an eager insert
        return this.patchRow(this.db.tasks, id, { deleted: true });
      case 'tags': return this.patchRow(this.db.tags, id, { deleted: true });
      case 'templates': return this.patchRow(this.db.templates, id, { deleted: true });
    }
  }

  /**
   * Returns the stamp written so the caller's mirror can match. Two hardenings
   * at this choke point:
   * - `{...ref}`: undo paths hand back a ref read from the $state mirror — a
   *   deep proxy IndexedDB cannot structured-clone (the DataCloneError family,
   *   4th sighting). updateQueue below already copies for the same reason.
   * - nextStamp, not Date.now(): a future-stamped ref synced in from a device
   *   with a fast clock would otherwise beat every later change here and keep
   *   resurrecting itself ("changing something must always supersede it").
   */
  async setCurrentTask(ref: CurrentTaskRef | null): Promise<number> {
    return this.db.transaction('rw', this.db.kv, async () => {
      const row = await this.db.kv.get('currentTask');
      const prior = readStamped<CurrentTaskRef | null>(row?.value, (v) =>
        v === null || (typeof v === 'object' && 'taskId' in (v as object))).updatedAt;
      const updatedAt = nextStamp(prior);
      await this.db.kv.put({
        key: 'currentTask',
        value: { data: ref === null ? null : { ...ref }, updatedAt },
      });
      return updatedAt;
    });
  }

  async getSettings(): Promise<Settings> {
    const row = await this.db.kv.get('settings');
    const parsed = readStamped<Partial<Settings>>(row?.value, (v) =>
      typeof v === 'object' && v !== null && !('data' in (v as object)));
    return { ...DEFAULT_SETTINGS, ...(parsed.data ?? {}) };
  }

  /**
   * Replace the day queue, returning the stamp written so the caller's mirror
   * can hold the same merge key the database does.
   */
  async updateQueue(ids: string[]): Promise<number> {
    return this.db.transaction('rw', this.db.kv, async () => {
      const row = await this.db.kv.get('dayQueue');
      const prior = readStamped<string[]>(row?.value, Array.isArray).updatedAt;
      const updatedAt = nextStamp(prior);
      await this.db.kv.put({ key: 'dayQueue', value: { data: [...ids], updatedAt } });
      return updatedAt;
    });
  }

  /** nextStamp for the same reason as setCurrentTask; returns the stamp written. */
  async updateSettings(patch: Partial<Settings>): Promise<number> {
    return this.db.transaction('rw', this.db.kv, async () => {
      const row = await this.db.kv.get('settings');
      const parsed = readStamped<Partial<Settings>>(row?.value, (v) =>
        typeof v === 'object' && v !== null && !('data' in (v as object)));
      const updatedAt = nextStamp(parsed.updatedAt);
      // SPARSE on purpose — no DEFAULT_SETTINGS spread. This blob syncs, and
      // materializing defaults into it froze whatever this app version's
      // defaults were as if the user had chosen them (see RemoteSnapshot.settings).
      // Reads apply defaults at the edge (getSettings/loadState).
      await this.db.kv.put({
        key: 'settings',
        value: { data: { ...(parsed.data ?? {}), ...patch }, updatedAt },
      });
      return updatedAt;
    });
  }

  // ── sync support (spec §8) ───────────────────────────────────────────────

  /** Full store INCLUDING tombstones — what the sync merge operates on. */
  async loadSnapshot(): Promise<RemoteSnapshot> {
    const state = await this.loadState();
    const [lists, tasks, tags, templates, eggs, settingsRow, burdenLedger] = await Promise.all([
      this.db.lists.toArray(), this.db.tasks.toArray(),
      this.db.tags.toArray(), this.db.templates.toArray(),
      this.getKv<StoredDelight>('eggState'),
      this.db.kv.get('settings'),
      this.getKv<BurdenLedger>('burdenLedger'),
    ]);
    // The snapshot feeds sync, so it must carry settings SPARSE — loadState
    // materialized defaults into `state.settings` for the app's own use, and
    // letting those reach active.json is the materialization bug again.
    const sparseSettings = readStamped<Partial<Settings>>(settingsRow?.value, (v) =>
      typeof v === 'object' && v !== null && !('data' in (v as object))).data ?? {};
    // Only the achievement half travels. The rest of eggState is pacing — what
    // has been shown lately, the quiet-time clock — which describes this device
    // and would gag another one if it were shared.
    const delight: DelightProgress | undefined = eggs ? storedToProgress(eggs) : undefined;
    return {
      ...state, lists, tasks, tags, templates,
      settings: sparseSettings,
      ...(delight ? { delight } : {}),
      ...(burdenLedger && Object.keys(burdenLedger).length ? { burdenLedger } : {}),
    };
  }

  /**
   * Write a merged snapshot back — one transaction, all-or-nothing.
   *
   * Deliberately NOT a wholesale swap. The snapshot was read before the sync
   * went to the network, and with a large library that round trip takes
   * seconds; anything the user did in the meantime is newer than what this
   * snapshot holds. Clearing the tables and re-writing it verbatim undid that
   * work — a list deleted mid-sync came back, a task ticked off mid-sync came
   * back unfinished — and, because the tombstone was destroyed rather than
   * overruled, the delete could never propagate either.
   *
   * So every row re-runs the merge's own newest-wins rule against whatever is
   * in storage at write time, and rows created since the read are left alone
   * (absent from the snapshot is exactly how the merge already treats a row
   * only one side knows about). That makes this write idempotent and
   * order-independent, which is what a background sync needs it to be.
   */
  async replaceAll(snap: RemoteSnapshot): Promise<void> {
    await this.db.transaction('rw', [this.db.lists, this.db.tasks, this.db.tags, this.db.templates, this.db.kv], async () => {
      await Promise.all([
        this.applyRows(this.db.lists, snap.lists),
        this.applyRows(this.db.tasks, snap.tasks),
        this.applyRows(this.db.tags, snap.tags),
        this.applyRows(this.db.templates, snap.templates),
        this.applyStamped('currentTask', snap.currentTask, snap.currentTaskUpdatedAt),
        this.applyStamped('settings', snap.settings, snap.settingsUpdatedAt),
        this.applyStamped('dayQueue', snap.queueIds, snap.queueUpdatedAt),
      ]);
      // Merge the achievement half back in WITHOUT touching this device's
      // pacing fields (seen / lastPresentedAt / presentedToday). Read-modify-
      // write inside the same transaction so a concurrent save cannot lose it,
      // and by union/max so a discovery earned mid-sync is not erased either.
      // Same read-modify-write contract as delight below: the day another
      // device measured first must win by the ledger's own rule, not by
      // whoever wrote storage last.
      if (snap.burdenLedger && Object.keys(snap.burdenLedger).length) {
        const row = await this.db.kv.get('burdenLedger');
        const current = (row?.value as BurdenLedger | undefined) ?? {};
        await this.db.kv.put({
          key: 'burdenLedger',
          value: mergeBurdenLedger(current, snap.burdenLedger),
        });
      }
      if (snap.delight) {
        const row = await this.db.kv.get('eggState');
        const current = (row?.value as StoredDelight | undefined) ?? {};
        const won = mergeDelight(storedToProgress(current), snap.delight)!;
        await this.db.kv.put({
          key: 'eggState',
          value: {
            ...current,
            unlocks: won.unlocks,
            storyStage: won.storyStage,
            trivia: { correct: won.triviaCorrect, total: won.triviaTotal },
            streakDays: won.streakDays,
            lastCompletionDay: won.lastCompletionDay,
            bestStreakDays: won.bestStreakDays ?? won.streakDays,
            unlockGrants: won.unlockGrants ?? {},
            unlockRevokes: won.unlockRevokes ?? {},
            marks: won.marks ?? {},
          },
        });
      }
    });
  }

  /** Write only the incoming rows that beat what storage already holds. */
  private async applyRows<T extends { id: string; updatedAt: number; deleted: boolean }>(
    table: { toArray: () => Promise<T[]>; bulkPut: (rows: T[]) => Promise<unknown> },
    incoming: T[],
  ): Promise<void> {
    const mine = new Map((await table.toArray()).map((row) => [row.id, row]));
    const wins = incoming.filter((row) => {
      const existing = mine.get(row.id);
      return existing === undefined || supersedes(row, existing);
    });
    if (wins.length) await table.bulkPut(wins);
  }

  /**
   * Same guard for the stamped singletons. `>=` rather than `>` so a merge that
   * simply agrees with what is stored still rewrites it — only a strictly newer
   * local change wins.
   */
  private async applyStamped(key: 'currentTask' | 'settings' | 'dayQueue', data: unknown, updatedAt: number): Promise<void> {
    const row = await this.db.kv.get(key);
    const value = row?.value;
    const stored = typeof value === 'object' && value !== null && 'updatedAt' in value
      ? (value as { updatedAt: number }).updatedAt
      : 0;
    if (updatedAt >= stored) await this.db.kv.put({ key, value: { data, updatedAt } });
  }

  /** Generic device-local kv (delight state etc.) — not part of sync snapshots. */
  async getKv<T>(key: string): Promise<T | null> {
    const row = await this.db.kv.get(key);
    return (row?.value as T | undefined) ?? null;
  }

  async setKv<T>(key: string, value: T): Promise<void> {
    await this.db.kv.put({ key, value });
  }

  /** Device-local sync credentials — NEVER part of snapshots or synced files. */
  async getSyncAuth(): Promise<SyncConfig | null> {
    const row = await this.db.kv.get('syncAuth');
    return (row?.value as SyncConfig | undefined) ?? null;
  }

  async setSyncAuth(cfg: SyncConfig): Promise<void> {
    await this.db.kv.put({ key: 'syncAuth', value: cfg });
  }

  async clearSyncAuth(): Promise<void> {
    await this.db.kv.delete('syncAuth');
  }
}
