/**
 * Where a repeating task's copy has drifted from its rule. Every copy is born
 * from the RULE, so an edit made only to a copy quietly reverts next time; the
 * task editor names the difference and offers to make the rule match.
 *
 * The comparison and the patch live together so a field can't be checked
 * without also being carried, or carried without being checked.
 *
 * Notes are compared with every checklist box unticked, so working through a
 * copy's checklist is not drift but adding an item is. A deadline is never
 * compared: it is a date on the copy but an offset on the rule, set from the
 * recurrence editor, and pushing back one copy is usually a one-off.
 */
import { uncheckAll } from './checklist';
import { formatEstimate } from './estimate';
import type { List, RecurrenceTemplate, Tag, Task } from './types';

/** What the drift labels need to name things. */
export interface DriftContext {
  /** Live tags; ids missing from here are deleted tags and never count. */
  tags: Tag[];
  lists: List[];
  /** Lists whose names are hidden right now (locked while the app is locked). */
  hiddenListIds: Set<string>;
}

/**
 * The rule's side of every field where the copy differs, as short labels.
 *
 * @param task The copy being edited.
 * @param tpl The rule it was spawned from.
 * @param ctx Tags and lists, for naming the rule's values.
 * @returns One label per differing field; empty when copy and rule agree.
 */
export function ruleDrift(task: Task, tpl: RecurrenceTemplate, ctx: DriftContext): string[] {
  const drift: string[] = [];
  if (tpl.priority !== task.priority) drift.push(tpl.priority);
  if (tpl.estimateHours !== task.estimateHours) {
    drift.push(tpl.estimateHours === undefined ? 'no estimate' : formatEstimate(tpl.estimateHours));
  }
  const name = task.name.trim();
  const ruleName = tpl.name.trim();
  // An empty name is mid-typing, not drift.
  if (name !== '' && ruleName !== name) drift.push(ruleName === '' ? 'no name' : `“${ruleName}”`);

  if (tpl.listId !== task.listId) {
    const title = ctx.lists.find((l) => l.id === tpl.listId && !l.deleted)?.title;
    drift.push(ctx.hiddenListIds.has(tpl.listId) ? 'in a locked list' : `in ${title ?? 'another list'}`);
  }

  // Order means nothing, and a deleted tag is carried on both sides without
  // showing anywhere, so only live tags are compared.
  const live = new Map(ctx.tags.filter((t) => !t.deleted).map((t) => [t.id, t.name]));
  const ruleTags = tpl.tagIds.filter((id) => live.has(id));
  const copyTags = new Set(task.tagIds.filter((id) => live.has(id)));
  if (ruleTags.length !== copyTags.size || !ruleTags.every((id) => copyTags.has(id))) {
    drift.push(ruleTags.length === 0 ? 'no tags' : ruleTags.map((id) => live.get(id)).join(', '));
  }

  if (tpl.timeboxMinutes !== task.timeboxMinutes) {
    drift.push(tpl.timeboxMinutes === undefined ? 'no timebox' : `${tpl.timeboxMinutes} min timebox`);
  }

  const ruleAlerts = JSON.stringify(tpl.alerts ?? []);
  if (ruleAlerts !== JSON.stringify(task.alerts ?? [])) {
    drift.push((tpl.alerts ?? []).length === 0 ? 'no alerts' : 'different alerts');
  }

  const ruleNotes = comparableNotes(tpl.notes);
  if (ruleNotes !== comparableNotes(task.notes)) drift.push(ruleNotes === '' ? 'no notes' : 'different notes');
  return drift;
}

/** A checklist item with no text yet: the checklist's add button has just made it. */
const EMPTY_ITEM_RE = /^\s*[-*] \[[ xX]\]\s*$/;

/**
 * Notes reduced to what a rule should care about: boxes unticked, and neither
 * an empty item still being typed nor trailing whitespace counts.
 */
function comparableNotes(notes: string): string {
  return uncheckAll(notes)
    .split('\n')
    .filter((line) => !EMPTY_ITEM_RE.test(line))
    .join('\n')
    .trimEnd();
}

/**
 * The rule patch that makes the rule match this copy, for every field
 * `ruleDrift` compares.
 *
 * @param task The copy whose values the rule should take.
 * @returns A patch for the rule; the name is left out while it is empty.
 */
export function ruleMatchPatch(task: Task): Partial<RecurrenceTemplate> {
  const name = task.name.trim();
  return {
    listId: task.listId,
    priority: task.priority,
    estimateHours: task.estimateHours,
    ...(name !== '' ? { name } : {}),
    // A plain copy: the task's own array may be a reactive proxy, which
    // IndexedDB cannot store.
    tagIds: [...task.tagIds],
    timeboxMinutes: task.timeboxMinutes,
    alerts: (task.alerts ?? []).map((a) => ({ ...a })),
    // Unticked, so every new copy starts its checklist fresh.
    notes: uncheckAll(task.notes),
  };
}
