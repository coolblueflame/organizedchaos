import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('./');
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const req = indexedDB.deleteDatabase('organizedchaos');
        req.onsuccess = req.onerror = req.onblocked = () => resolve();
      }),
  );
  await page.reload();
  await page.getByTestId('new-list').waitFor();
});

test('after-completion task respawns after the interval (clock time-travel)', async ({ page }) => {
  await page.getByTestId('new-list').click();
  await page.getByTestId('new-list-input').fill('Rec');
  await page.getByTestId('new-list-input').press('Enter');
  await page.getByTestId('new-task').click();
  await page.getByTestId('task-name-input').fill('water plants');
  await page.getByTestId('task-recur-row').click();
  await page.getByTestId('recur-mode-afterCompletion').click();
  await page.getByTestId('recur-interval').fill('3');
  await page.getByTestId('recur-save').click();
  await page.getByTestId('task-collapse').click();

  const row = page.getByTestId(/^task-row-/).first();
  const id = (await row.getAttribute('data-testid'))!.replace('task-row-', '');
  await page.getByTestId(`task-check-${id}`).click();
  await expect(page.getByTestId(/^task-row-/)).toHaveCount(0);
  // The row leaves the screen before the save lands. Wait for the finished
  // task on disk and for nothing more: from here the app may close at any
  // moment, and the repeat has to be scheduled already.
  await expect.poll(() => page.evaluate((taskId) => new Promise<boolean>((resolve) => {
    const open = indexedDB.open('organizedchaos');
    open.onsuccess = () => {
      const req = open.result.transaction('tasks').objectStore('tasks').get(taskId);
      req.onsuccess = () => { open.result.close(); resolve(req.result?.completedAt !== undefined); };
    };
  }), id), { intervals: [5] }).toBe(true);

  // Four days later, reopening the app resurrects it via the init sweep.
  await page.clock.install({ time: Date.now() + 4 * 86_400_000 });
  await page.reload();
  await page.getByTestId('new-task').waitFor();
  await expect(page.getByTestId(/^task-row-/).first()).toContainText('water plants');
  await expect(page.getByTestId(`task-row-${id}`), 'a fresh copy, not the finished one').toHaveCount(0);
});

test('recurring screen lists, pauses, and deletes templates', async ({ page }) => {
  await page.getByTestId('new-list').click();
  await page.getByTestId('new-list-input').fill('Rec');
  await page.getByTestId('new-list-input').press('Enter');
  await page.getByTestId('new-task').click();
  await page.getByTestId('task-name-input').fill('weekly thing');
  await page.getByTestId('task-recur-row').click();
  await page.getByTestId('recur-mode-weekly').click();
  await page.getByTestId('recur-weekday-1').click();
  await page.getByTestId('recur-save').click();
  await page.getByTestId('back').click();

  await page.getByTestId('recurring-link').click();
  const row = page.getByTestId(/^recurring-row-/).first();
  await expect(row).toContainText('weekly thing');
  await expect(row).toContainText('every Mon');
  const id = (await row.getAttribute('data-testid'))!.replace('recurring-row-', '');

  // Tapping the row opens the cadence editor, same as the pencil does.
  await page.getByTestId(`recurring-open-${id}`).click();
  await expect(page.getByTestId('recur-save')).toBeVisible();
  await page.getByTestId(`recurring-open-${id}`).click(); // and closes it again
  await expect(page.getByTestId('recur-save')).toHaveCount(0);
  await page.getByTestId(`recurring-edit-${id}`).click();
  await expect(page.getByTestId('recur-save'), 'the pencil still works too').toBeVisible();
  await page.getByTestId(`recurring-edit-${id}`).click();

  await page.getByTestId(`recurring-pause-${id}`).click();
  await expect(row).toContainText('paused');
  page.on('dialog', (d) => void d.accept());
  await page.getByTestId(`recurring-delete-${id}`).click();
  await expect(page.getByTestId(`recurring-row-${id}`)).toHaveCount(0);
});

test('recurring rows surface the live copy, re-home it, and turn up in search', async ({ page }) => {
  // Two lists; the recurring task starts in Rec.
  await page.getByTestId('new-list').click();
  await page.getByTestId('new-list-input').fill('Garden');
  await page.getByTestId('new-list-input').press('Enter');
  await page.getByTestId('back').click();
  await page.getByTestId('new-list').click();
  await page.getByTestId('new-list-input').fill('Rec');
  await page.getByTestId('new-list-input').press('Enter');
  await page.getByTestId('new-task').click();
  await page.getByTestId('task-name-input').fill('water the ferns');
  await page.getByTestId('task-recur-row').click();
  await page.getByTestId('recur-mode-afterCompletion').click();
  await page.getByTestId('recur-interval').fill('3');
  await page.getByTestId('recur-save').click();
  await page.getByTestId('task-collapse').click();
  await page.getByTestId('back').click();

  await page.getByTestId('recurring-link').click();
  const row = page.getByTestId(/^recurring-row-/).first();
  const tplId = (await row.getAttribute('data-testid'))!.replace('recurring-row-', '');

  // The live copy is named, and the jump lands in its list.
  await expect(page.getByTestId(`recurring-jump-${tplId}`)).toContainText('open copy in Rec');
  await page.getByTestId(`recurring-jump-${tplId}`).click();
  await expect(page.getByTestId(/^task-row-/).filter({ hasText: 'water the ferns' })).toHaveCount(1);
  await page.getByTestId('back').click();

  // Re-homing the rule moves the open copy with it.
  await page.getByTestId('recurring-link').click();
  const garden = await page.getByTestId(`recurring-move-${tplId}`)
    .locator('option', { hasText: 'Garden' }).getAttribute('value');
  await page.getByTestId(`recurring-move-${tplId}`).selectOption(garden!);
  await expect(page.getByTestId(`recurring-jump-${tplId}`)).toContainText('open copy in Garden');
  await page.getByTestId(`recurring-jump-${tplId}`).click();
  await expect(page.getByTestId(/^task-row-/).filter({ hasText: 'water the ferns' })).toHaveCount(1);
  await page.getByTestId('back').click();

  // The RULE is findable by search, between live and done.
  await page.getByTestId('search-entry').click();
  await page.getByTestId('search-input').fill('ferns');
  await expect(page.getByTestId('search-recurring')).toContainText('water the ferns');
  await page.getByTestId(`search-tpl-${tplId}`).click();
  await expect(page.getByTestId(`recurring-row-${tplId}`)).toBeVisible();
  // …and it lands ON that rule with its editor already open, rather than
  // dumping you at the top of the screen to find it again (2026-08-05 ask).
  await expect(page.getByTestId(`recurring-open-${tplId}`)).toHaveAttribute('aria-expanded', 'true');
  await expect(page).toHaveURL(new RegExp(`#/recurring/${tplId}$`));
});

test('editor shows the cadence summary on a recurring task', async ({ page }) => {
  await page.getByTestId('new-list').click();
  await page.getByTestId('new-list-input').fill('Rec');
  await page.getByTestId('new-list-input').press('Enter');
  await page.getByTestId('new-task').click();
  await page.getByTestId('task-name-input').fill('rent');
  await page.getByTestId('task-recur-row').click();
  await page.getByTestId('recur-mode-monthly').click();
  await page.getByTestId('recur-monthday').fill('1');
  await page.getByTestId('recur-deadline-offset').fill('5');
  await page.getByTestId('recur-save').click();
  await expect(page.getByTestId('task-recur-row')).toContainText('monthly on the 1st · deadline +5d');

  // 0 is not "unset": it means due the day the task appears, and must survive save.
  await page.getByTestId('task-recur-row').click();
  await page.getByTestId('recur-deadline-offset').fill('0');
  await page.getByTestId('recur-save').click();
  await expect(page.getByTestId('task-recur-row')).toContainText('monthly on the 1st · due same day');
});

test('every-2-weeks and multi-day monthly round-trip through the editor', async ({ page }) => {
  await page.getByTestId('new-list').click();
  await page.getByTestId('new-list-input').fill('Cadence');
  await page.getByTestId('new-list-input').press('Enter');
  await page.getByTestId('new-task').click();
  await page.getByTestId('task-name-input').fill('deep clean');
  await page.getByTestId('task-recur-row').click();

  // Every second Monday.
  await page.getByTestId('recur-mode-weekly').click();
  await page.getByTestId('recur-weekday-1').click();
  await page.getByTestId('recur-every-weeks').selectOption('2');
  await page.getByTestId('recur-save').click();
  await expect(page.getByTestId('task-recur-row')).toContainText('every 2 weeks on Mon');

  // Reopening keeps the choice — the select survives the round trip.
  await page.getByTestId('task-recur-row').click();
  await expect(page.getByTestId('recur-every-weeks')).toHaveValue('2');

  // Switch to monthly: the 15th AND the true last day.
  await page.getByTestId('recur-mode-monthly').click();
  await page.getByTestId('recur-monthday').fill('15');
  await page.getByTestId('recur-last-day').click();
  await page.getByTestId('recur-save').click();
  await expect(page.getByTestId('task-recur-row')).toContainText('monthly on the 15th and last day');

  // Round-trip again, drop the 15th via its chip: only "last day" remains.
  await page.getByTestId('task-recur-row').click();
  await page.getByTestId('recur-monthday-drop-15').click();
  await page.getByTestId('recur-save').click();
  await expect(page.getByTestId('task-recur-row')).toContainText('monthly on the last day');
});

test('editing a recurring task shows the rule drift, and one tap adopts it', async ({ page }) => {
  await page.getByTestId('new-list').click();
  await page.getByTestId('new-list-input').fill('Lake');
  await page.getByTestId('new-list-input').press('Enter');
  await page.getByTestId('new-task').click();
  await page.getByTestId('task-name-input').fill('go for a walk');
  await page.getByTestId('task-recur-row').click();
  await page.getByTestId('recur-mode-afterCompletion').click();
  await page.getByTestId('recur-interval').fill('1');
  await page.getByTestId('recur-save').click();

  // In step with its rule: no drift line.
  await expect(page.getByTestId('rule-drift')).toHaveCount(0);

  // Bump the instance to MAX — the exact 2026-08-11 surprise: the rule
  // still says medium, and tomorrow's spawn would be born medium.
  await page.getByTestId('priority-max').click();
  await expect(page.getByTestId('rule-drift')).toContainText('medium');
  await expect(page.getByTestId('rule-drift')).toContainText('future spawns follow it');

  // One explicit tap makes the rule match — drift gone, and it STAYS gone
  // across a collapse/expand (the rule really changed, not just the line).
  await page.getByTestId('rule-adopt').click();
  await expect(page.getByTestId('rule-drift')).toHaveCount(0);
  await page.getByTestId('task-collapse').click();
  await page.getByText('go for a walk', { exact: true }).click();
  await expect(page.getByTestId('rule-drift')).toHaveCount(0);

  // A rename drifts too (2026-09-06 ask): the rule keeps its old name and
  // every future spawn would be born under it. Same nudge, same one tap.
  await page.getByTestId('task-name-input').fill('go for a long walk');
  await page.getByTestId('task-name-input').blur();
  await expect(page.getByTestId('rule-drift')).toContainText('go for a walk');
  await page.getByTestId('rule-adopt').click();
  await expect(page.getByTestId('rule-drift')).toHaveCount(0);
  // The rule itself now carries the new name, not just the drift line.
  await page.goto('./#/recurring');
  await expect(page.getByTestId(/^recurring-row-/)).toContainText('go for a long walk');
});

test('tags and timebox set on a copy can go back to its rule, and the next copy has them', async ({ page }) => {
  await page.getByTestId('new-list').click();
  await page.getByTestId('new-list-input').fill('Yard');
  await page.getByTestId('new-list-input').press('Enter');
  await page.getByTestId('new-task').click();
  await page.getByTestId('task-name-input').fill('water plants');
  await page.getByTestId('task-recur-row').click();
  await page.getByTestId('recur-mode-afterCompletion').click();
  await page.getByTestId('recur-interval').fill('1');
  await page.getByTestId('recur-save').click();
  await expect(page.getByTestId('rule-drift')).toHaveCount(0);

  await page.getByTestId('new-tag').click();
  await page.getByTestId('new-tag-input').fill('garden');
  await page.getByTestId('new-tag-input').press('Enter');
  await expect(page.getByTestId('rule-drift')).toContainText('no tags');
  await page.getByTestId('task-timebox-input').fill('25');
  await page.getByTestId('task-timebox-input').blur();
  await expect(page.getByTestId('rule-drift')).toContainText('no timebox');

  await page.getByTestId('rule-adopt').click();
  await expect(page.getByTestId('rule-drift')).toHaveCount(0);
  await page.getByTestId('task-collapse').click();

  const id = (await page.getByTestId(/^task-row-/).first().getAttribute('data-testid'))!.replace('task-row-', '');
  await page.getByTestId(`task-check-${id}`).click();
  await expect.poll(() => page.evaluate((taskId) => new Promise<boolean>((resolve) => {
    const open = indexedDB.open('organizedchaos');
    open.onsuccess = () => {
      const req = open.result.transaction('tasks').objectStore('tasks').get(taskId);
      req.onsuccess = () => { open.result.close(); resolve(req.result?.completedAt !== undefined); };
    };
  }), id), { intervals: [5] }).toBe(true);

  await page.clock.install({ time: Date.now() + 2 * 86_400_000 });
  await page.reload();
  const copy = page.getByTestId(/^task-row-/).first();
  await expect(copy).toContainText('water plants');
  await expect(page.getByTestId(`task-row-${id}`), 'a fresh copy, not the finished one').toHaveCount(0);
  await expect(copy).toContainText('garden');
  await page.getByText('water plants', { exact: true }).click();
  await expect(page.getByTestId('task-timebox-input')).toHaveValue('25');
  await expect(page.getByTestId('rule-drift')).toHaveCount(0);
});

test("ticking a copy's checklist is not drift, but a new item is", async ({ page }) => {
  await page.getByTestId('new-list').click();
  await page.getByTestId('new-list-input').fill('Yard');
  await page.getByTestId('new-list-input').press('Enter');
  await page.getByTestId('new-task').click();
  await page.getByTestId('task-name-input').fill('water plants');
  await page.getByTestId('task-notes-input').fill('- [ ] front pots');
  await page.getByTestId('task-notes-input').blur();
  await page.getByTestId('task-recur-row').click();
  await page.getByTestId('recur-mode-afterCompletion').click();
  await page.getByTestId('recur-interval').fill('1');
  await page.getByTestId('recur-save').click();
  await expect(page.getByTestId('rule-drift')).toHaveCount(0);

  const id = (await page.getByTestId(/^task-row-/).first().getAttribute('data-testid'))!.replace('task-row-', '');
  await page.getByTestId(`check-item-${id}-0`).click();
  await expect(page.getByTestId('task-notes-input')).toHaveValue('- [x] front pots');
  await expect(page.getByTestId('rule-drift')).toHaveCount(0);

  await page.getByTestId('task-notes-input').fill('- [x] front pots\n- [ ] back pots');
  await page.getByTestId('task-notes-input').blur();
  await expect(page.getByTestId('rule-drift')).toContainText('different notes');
  await page.getByTestId('rule-adopt').click();
  await expect(page.getByTestId('rule-drift')).toHaveCount(0);
});

test("deleting a recurring copy offers to stop the rule — and doesn't whack-a-mole", async ({ page }) => {
  await page.getByTestId('new-list').click();
  await page.getByTestId('new-list-input').fill('Lake');
  await page.getByTestId('new-list-input').press('Enter');
  await page.getByTestId('new-task').click();
  await page.getByTestId('task-name-input').fill('stretch');
  await page.getByTestId('task-recur-row').click();
  await page.getByTestId('recur-mode-afterCompletion').click();
  await page.getByTestId('recur-interval').fill('1');
  await page.getByTestId('recur-save').click();

  // Delete the copy: the toast carries the second, rule-ending choice.
  const row = page.getByTestId(/^task-row-/).first();
  const id = (await row.getAttribute('data-testid'))!.replace('task-row-', '');
  await page.getByTestId(`task-delete-${id}`).click(); // arm…
  await page.getByTestId(`task-delete-${id}`).click(); // …confirm
  await expect(page.getByTestId('toast-extra')).toHaveText('stop repeating too');

  // Reloading (the sweep runs at init) must NOT resurrect it today —
  // the 2026-08-11 whack-a-mole.
  await page.reload();
  await page.getByTestId('new-task').waitFor();
  await expect(page.getByText('stretch', { exact: true })).toHaveCount(0);

  // A plain (non-recurring) delete never shows the offer.
  await page.getByTestId('new-task').click();
  await page.getByTestId('task-name-input').fill('one-off');
  const row2 = page.getByTestId(/^task-row-/).first();
  const id2 = (await row2.getAttribute('data-testid'))!.replace('task-row-', '');
  await page.getByTestId(`task-delete-${id2}`).click();
  await page.getByTestId(`task-delete-${id2}`).click();
  await expect(page.getByTestId('undo-toast')).toBeVisible();
  await expect(page.getByTestId('toast-extra')).toHaveCount(0);
});

test('an untouched reopen-save keeps a fortnight rule on ITS weeks', async ({ page }) => {
  // Pinned: Wed Aug 12 2026 — anchor week Aug 9–15 is ON, its Monday is
  // already past, so the first spawn is Mon Aug 24 (Aug 17 sits in the
  // off week).
  await page.clock.install({ time: new Date('2026-08-12T10:00:00') });
  await page.getByTestId('new-list').click();
  await page.getByTestId('new-list-input').fill('Cycles');
  await page.getByTestId('new-list-input').press('Enter');
  await page.getByTestId('new-task').click();
  await page.getByTestId('task-name-input').fill('fortnight chore');
  await page.getByTestId('task-recur-row').click();
  await page.getByTestId('recur-mode-weekly').click();
  await page.getByTestId('recur-weekday-1').click();
  await page.getByTestId('recur-every-weeks').selectOption('2');
  await page.getByTestId('recur-save').click();
  await page.getByTestId('task-collapse').click();
  await page.getByTestId('back').click();

  await page.getByTestId('recurring-link').click();
  const row = page.getByTestId(/^recurring-row-/).first();
  await expect(row).toContainText('every 2 weeks on Mon');
  await expect(row).toContainText('next: 8/24');
  const id = (await row.getAttribute('data-testid'))!.replace('recurring-row-', '');

  // Six days on — Tue Aug 18, the OFF week. Reopen the editor and save
  // without changing a thing: the phase must hold. (The review-caught bug
  // re-anchored on every save, flipping the on-weeks — this exact flow
  // showed "next: 8/31" and every later spawn a week off.)
  await page.clock.setFixedTime(new Date('2026-08-18T10:00:00'));
  await page.getByTestId(`recurring-edit-${id}`).click();
  await page.getByTestId('recur-save').click();
  // "Still 8/24" is a NEGATIVE (the save must not change it) — settle past
  // the async re-arm before asserting, or the read lands on the stale row.
  await expect(page.getByTestId('recur-save')).toHaveCount(0); // editor closed = save done
  await page.waitForTimeout(300);
  await expect(row).toContainText('next: 8/24');
});

test('a peppered task respawns instantly and the dice announce it', async ({ page }) => {
  // 2026-08-20 ask: chance-mode recurrence. Base 100% makes the lottery
  // deterministic for the test; real use is the whole point of lower numbers.
  await page.getByTestId('new-list').click();
  await page.getByTestId('new-list-input').fill('Spice');
  await page.getByTestId('new-list-input').press('Enter');
  await page.getByTestId('new-task').click();
  await page.getByTestId('task-name-input').fill('stretch a little');
  await page.getByTestId('task-recur-row').click();
  await page.getByTestId('recur-mode-chance').click();
  await page.getByTestId('recur-chance-base').fill('100');
  await page.getByTestId('recur-chance-boost').fill('0');
  await page.getByTestId('recur-save').click();
  await page.getByTestId('task-collapse').click();
  // A normal MAX task alongside — at 100% the pepper must beat even it.
  await page.getByTestId('new-task').click();
  await page.getByTestId('task-name-input').fill('important thing');
  await page.getByTestId('priority-max').click();
  await page.waitForTimeout(250);
  await page.getByTestId('task-collapse').last().click();

  // Complete the pepper: it returns to the pool IMMEDIATELY — no rollover,
  // no reopen — that instant respawn is the mechanic (deterministic spawn
  // id, so the row simply reappears).
  const row = page.getByTestId(/^task-row-/).filter({ hasText: 'stretch a little' }).first();
  const id = (await row.getAttribute('data-testid'))!.replace('task-row-', '');
  await page.getByTestId(`task-check-${id}`).click();
  await expect(page.getByTestId(`task-row-${id}`)).toHaveCount(0);
  await expect(page.getByTestId(/^task-row-/).filter({ hasText: 'stretch a little' }),
    'back in the pool the moment it completes').toHaveCount(1);

  // And the randomizer serves it via the pepper roll, saying so.
  await page.getByTestId('back').click();
  await page.getByTestId('big-button').click();
  await expect(page.getByTestId('draw-card')).toContainText('stretch a little');
  await expect(page.getByTestId('draw-pepper')).toBeVisible();
});

test('the recurring screen can be re-ordered, and remembers which order', async ({ page }) => {
  // 2026-08-30 ask. Before this the rules arrived in storage order — which is
  // to say the order their random ids happened to land in.
  const rule = async (list: string, name: string) => {
    await page.getByTestId('new-task').click();
    await page.getByTestId('task-name-input').fill(name);
    await page.getByTestId('task-recur-row').click();
    await page.getByTestId('recur-mode-afterCompletion').click();
    await page.getByTestId('recur-interval').fill('2');
    await page.getByTestId('recur-save').click();
    await page.getByTestId('task-collapse').last().click();
    void list;
  };

  await page.getByTestId('new-list').click();
  await page.getByTestId('new-list-input').fill('Alpha');
  await page.getByTestId('new-list-input').press('Enter');
  await rule('Alpha', 'zebra rule');
  await page.getByTestId('back').click();
  await page.getByTestId('new-list').click();
  await page.getByTestId('new-list-input').fill('Beta');
  await page.getByTestId('new-list-input').press('Enter');
  await rule('Beta', 'apple rule');
  await page.getByTestId('back').click();

  await page.getByTestId('recurring-link').click();
  // Default groups by list, with the list's own name as the heading.
  await expect(page.getByTestId('recurring-sort')).toContainText('by list');
  await expect(page.getByTestId('recurring-group-Alpha')).toBeVisible();
  await expect(page.getByTestId('recurring-group-Beta')).toBeVisible();

  // Cycling to a–z drops the headings and sorts across every list.
  await page.getByTestId('recurring-sort').click();
  await expect(page.getByTestId('recurring-sort')).toContainText('a–z');
  await expect(page.getByTestId('recurring-group-Alpha')).toHaveCount(0);
  const names = page.locator('[data-testid^="recurring-open-"] .name');
  await expect(names.first()).toHaveText('apple rule');

  // The choice is a setting, so it survives a reload.
  await page.reload();
  await expect(page.getByTestId('recurring-sort')).toContainText('a–z');
});

test('a daily "after done" task finished just after midnight is back on today\'s list by morning', async ({ page }) => {
  // 2026-09-07 report. The clock is pinned at 00:30: still yesterday to the
  // app (rollover 04:00), so "one day after done" means the rollover that is
  // three and a half hours away, not 00:30 tomorrow.
  //
  // Two mechanisms keep that promise and either one alone is enough: the
  // arming counts app days, and the sweep realigns a spawn armed by older
  // arithmetic. Breaking one leaves the other to cover — so a change here is
  // only proven broken when the copy fails to return with BOTH disabled.
  const poke = () => page.evaluate(() => (window as unknown as { __ocTickClock?: () => void }).__ocTickClock?.());
  const smallHours = new Date();
  smallHours.setHours(0, 30, 0, 0);
  await page.clock.setFixedTime(smallHours);
  await poke();

  await page.getByTestId('new-list').click();
  await page.getByTestId('new-list-input').fill('Nightly');
  await page.getByTestId('new-list-input').press('Enter');
  await page.getByTestId('new-task').click();
  await page.getByTestId('task-name-input').fill('read a chapter');
  await page.getByTestId('task-recur-row').click();
  await page.getByTestId('recur-mode-afterCompletion').click();
  await page.getByTestId('recur-interval').fill('1');
  await page.getByTestId('recur-save').click();
  await page.getByTestId('task-collapse').click();
  const row = page.getByTestId(/^task-row-/).first();
  const id = (await row.getAttribute('data-testid'))!.replace('task-row-', '');
  await page.getByTestId(`task-check-${id}`).click();
  await expect(page.getByTestId(`task-row-${id}`)).toHaveCount(0);

  /*
    Wait for the completion to finish arming the rule before touching the
    clock. Completing patches the row out of the list and arms its rule a few
    awaits later, so moving time forward in that gap makes the arming compute
    from MORNING — landing on tomorrow's rollover, which is a mocked-clock
    artifact rather than anything a real night can do.
  */
  const armedAt = () => page.evaluate(() => new Promise<number | null>((resolve) => {
    const req = indexedDB.open('organizedchaos');
    req.onsuccess = () => {
      const tx = req.result.transaction('templates', 'readonly');
      const all = tx.objectStore('templates').getAll();
      tx.oncomplete = () => resolve((all.result[0]?.nextSpawnAt as number | undefined) ?? null);
    };
  }));
  await expect.poll(armedAt).not.toBeNull();

  // Morning: the sweep on visibility materialises the day's copy.
  const morning = new Date(smallHours);
  morning.setHours(6, 0, 0, 0);
  await page.clock.setFixedTime(morning);
  await poke();
  /*
    Returning to the app is what sweeps, and App.svelte only sweeps for a page
    that reports itself visible — a page owned by a parallel worker may not.
    Sweep the way a real morning does, repeatedly rather than exactly once:
    completing a task arms its rule AFTER the row leaves the screen, so a
    single sweep fired the instant the row vanishes can beat that write and
    find nothing to do.
  */
  await page.bringToFront();
  await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe('visible');
  const backOnTheList = async () => {
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    return page.getByTestId(/^task-row-/).filter({ hasText: 'read a chapter' }).count();
  };
  await expect.poll(backOnTheList, { timeout: 8000 }).toBe(1);
});

/** A Wednesday; the Tuesdays after it are 11/24, 12/1 and 12/8. */
async function atWednesday(page: import('@playwright/test').Page) {
  await page.clock.install({ time: new Date('2026-11-18T10:00:00') });
  await page.reload();
  await page.getByTestId('new-list').waitFor();
  await page.getByTestId('new-list').click();
  await page.getByTestId('new-list-input').fill('Home');
  await page.getByTestId('new-list-input').press('Enter');
}

/** Adds "bins" repeating every 2nd Tuesday from `start`, without saving. */
async function binsEveryOtherTuesday(page: import('@playwright/test').Page, start: string) {
  await page.getByTestId('new-task').click();
  await page.getByTestId('task-name-input').fill('bins');
  await page.getByTestId('task-recur-row').click();
  await page.getByTestId('recur-mode-weekly').click();
  await page.getByTestId('recur-weekday-2').click();
  await page.getByTestId('recur-every-weeks').selectOption('2');
  await page.getByTestId('recur-start').fill(start);
}

test('a start day next week sets the task aside until then, and its week is an on-week', async ({ page }) => {
  await atWednesday(page);
  await binsEveryOtherTuesday(page, '2026-11-24');
  await expect(page.getByTestId('recur-start-hint')).toContainText('first copy Tue 11/24');
  await page.getByTestId('recur-save').click();

  await expect(page.getByText('Set aside until Tue 11/24', { exact: true })).toBeVisible();
  await expect(page.getByTestId(/^task-row-/)).toHaveCount(0);

  await page.getByTestId('back').click();
  await page.getByTestId('recurring-link').click();
  const rule = page.getByTestId(/^recurring-row-/).first();
  await expect(rule).toContainText('every 2 weeks on Tue');
  await expect(rule).toContainText('next: 11/24');

  // On the start day it is back, as a fresh copy, and the off week is skipped.
  await page.clock.setSystemTime(new Date('2026-11-24T05:00:00'));
  await page.reload();
  await expect(page.getByTestId(/^recurring-row-/).first()).toContainText('next: 12/8');
  await page.evaluate(() => { location.hash = '#/'; });
  await page.getByTestId(/^list-row-/).filter({ hasText: 'Home' }).getByText('Home', { exact: true }).click();
  await expect(page.getByTestId(/^task-row-/).filter({ hasText: 'bins' })).toHaveCount(1);
});

test('the set-aside copy comes back with undo, and a past start leaves the copy in place', async ({ page }) => {
  await atWednesday(page);
  await binsEveryOtherTuesday(page, '2026-11-24');
  await page.getByTestId('recur-save').click();
  await expect(page.getByTestId(/^task-row-/)).toHaveCount(0);
  await page.keyboard.press('Control+z');
  // It comes back as it was left: open in its editor.
  await expect(page.getByTestId('task-name-input')).toHaveValue('bins');

  // A past start only says which weeks are on: 11/10's week, so 11/24 is next.
  await page.getByTestId('task-recur-row').click();
  await page.getByTestId('recur-start').fill('2026-11-10');
  await expect(page.getByTestId('recur-start-hint')).toContainText('weeks count from Tue 11/10; next copy Tue 11/24');
  await page.getByTestId('recur-save').click();
  await page.getByTestId('task-collapse').click();
  await expect(page.getByTestId(/^task-row-/).filter({ hasText: 'bins' })).toHaveCount(1);
});
