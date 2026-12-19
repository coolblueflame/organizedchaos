import { describe, expect, it } from 'vitest';
import { ruleDrift, ruleMatchPatch } from './ruleDrift';
import type { List, RecurrenceTemplate, Tag, Task } from './types';

const stamp = { createdAt: 0, updatedAt: 0, deleted: false };
const tags: Tag[] = [
  { id: 'g', name: 'garden', colorIndex: 0, ...stamp },
  { id: 'h', name: 'home', colorIndex: 1, ...stamp },
];
const lists: List[] = [
  { id: 'L1', title: 'Yard', sortMode: 'priority', ...stamp },
  { id: 'L2', title: 'House', sortMode: 'priority', ...stamp },
];
const rule: RecurrenceTemplate = {
  id: 'R', listId: 'L1', name: 'water plants', notes: 'rule notes', tagIds: [],
  priority: 'medium', mode: { kind: 'afterCompletion', interval: 1, unit: 'days' },
  paused: false, ...stamp,
};
const copy = (over: Partial<Task> = {}): Task => ({
  id: 'T', listId: 'L1', name: 'water plants', notes: 'rule notes', priority: 'medium',
  tagIds: [], inProgress: false, recurrenceId: 'R', ...stamp, ...over,
});
const drift = (task: Task, tpl = rule, hidden = new Set<string>()) =>
  ruleDrift(task, tpl, { tags, lists, hiddenListIds: hidden });

describe('ruleDrift', () => {
  it('is empty for a copy in step with its rule', () => {
    expect(drift(copy())).toEqual([]);
  });

  it("names the rule's tags when the copy's differ", () => {
    expect(drift(copy({ tagIds: ['g'] }))).toEqual(['no tags']);
    expect(drift(copy(), { ...rule, tagIds: ['h', 'g'] })).toEqual(['home, garden']);
  });

  it('ignores tag order and tags that have been deleted', () => {
    expect(drift(copy({ tagIds: ['h', 'g'] }), { ...rule, tagIds: ['g', 'h'] })).toEqual([]);
    expect(drift(copy({ tagIds: ['g', 'gone'] }), { ...rule, tagIds: ['g'] })).toEqual([]);
  });

  it("names the rule's timebox when the copy's differs", () => {
    expect(drift(copy({ timeboxMinutes: 25 }))).toEqual(['no timebox']);
    expect(drift(copy(), { ...rule, timeboxMinutes: 15 })).toEqual(['15 min timebox']);
  });

  it("names the rule's list when the copy has moved, unless that list is hidden", () => {
    expect(drift(copy({ listId: 'L2' }))).toEqual(['in Yard']);
    expect(drift(copy({ listId: 'L2' }), rule, new Set(['L1']))).toEqual(['in a locked list']);
  });

  it('keeps the existing checks: priority, estimate and name', () => {
    expect(drift(copy({ priority: 'max', estimateHours: 1, name: 'water ferns' })))
      .toEqual(['medium', 'no estimate', '“water plants”']);
    expect(drift(copy({ name: '  ' })), 'an empty name is mid-typing').toEqual([]);
  });

  it('names a notes difference', () => {
    expect(drift(copy({ notes: 'rule notes\n- [ ] back pots' }))).toEqual(['different notes']);
    expect(drift(copy({ notes: 'new notes' }), { ...rule, notes: '' })).toEqual(['no notes']);
  });

  it('ignores notes that differ only in ticked boxes', () => {
    const tpl = { ...rule, notes: 'before\n- [ ] front pots\n  * [ ] back pots' };
    expect(drift(copy({ notes: 'before\n- [x] front pots\n  * [X] back pots' }), tpl)).toEqual([]);
    expect(drift(copy({ notes: 'before\n- [x] front pots\n  * [ ] back pots\n- [ ] hanging pots' }), tpl),
      'an added item is a real change, ticks or not').toEqual(['different notes']);
  });

  it('names an alerts difference', () => {
    expect(drift(copy({ alerts: [{ at: '18:00' }] }))).toEqual(['no alerts']);
    expect(drift(copy({ alerts: [{ at: '18:00' }] }), { ...rule, alerts: [{ at: '17:00' }] }))
      .toEqual(['different alerts']);
    expect(drift(copy({ alerts: [] })), 'cleared and never set are the same to a rule').toEqual([]);
  });

  it('ignores an empty item still being typed, and trailing blank lines', () => {
    expect(drift(copy({ notes: 'rule notes\n- [ ] ' }))).toEqual([]);
    expect(drift(copy({ notes: 'rule notes\n\n' }))).toEqual([]);
  });
});

describe('ruleMatchPatch', () => {
  it('gives the rule the notes with every box unticked, so new copies start fresh', () => {
    expect(ruleMatchPatch(copy({ notes: '- [x] a\n  * [X] b\nplain [x] text' })).notes)
      .toBe('- [ ] a\n  * [ ] b\nplain [x] text');
  });

  it('carries every field the bar compares', () => {
    const task = copy({
      listId: 'L2', name: 'water ferns', priority: 'high', estimateHours: 0.5,
      tagIds: ['g'], timeboxMinutes: 25, notes: 'bring\n- [x] can\n- [ ] hose',
    });
    const patch = ruleMatchPatch(task);
    expect(patch).toEqual({
      listId: 'L2', name: 'water ferns', priority: 'high', estimateHours: 0.5,
      tagIds: ['g'], timeboxMinutes: 25, notes: 'bring\n- [ ] can\n- [ ] hose', alerts: [],
    });
    expect(drift(task, { ...rule, ...patch }),
      'a rule given the patch has nothing left to report').toEqual([]);
  });

  it('copies the tag list rather than sharing it', () => {
    const task = copy({ tagIds: ['g'] });
    expect(ruleMatchPatch(task).tagIds).not.toBe(task.tagIds);
  });

  it('leaves the name alone while it is empty', () => {
    expect(ruleMatchPatch(copy({ name: '' }))).not.toHaveProperty('name');
  });
});
