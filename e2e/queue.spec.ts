import { expect, test, type Page } from '@playwright/test';

test.skip(({ browserName }) => browserName !== 'chromium', 'queue flows on chromium');

async function reset(page: Page) {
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
}

async function makeList(page: Page, title: string) {
  await page.getByTestId('new-list').click();
  await page.getByTestId('new-list-input').fill(title);
  await page.getByTestId('new-list-input').press('Enter');
  await page.getByTestId('new-task').waitFor();
}

async function addTask(page: Page, name: string) {
  await page.getByTestId('new-task').click();
  await page.getByTestId('task-name-input').fill(name);
  await page.waitForTimeout(250); // let any re-sort settle before collapsing
  await page.getByTestId('task-collapse').last().click();
}

/** Expand a row by name, hit its editor's queue toggle, collapse again. */
async function queueByEditor(page: Page, name: string) {
  await page.getByTestId(/^task-row-/).filter({ hasText: name }).first().click();
  await page.getByTestId('task-queue-toggle').last().click();
  await expect(page.getByTestId('task-queue-toggle').last()).toContainText('in queue');
  // .last(): a re-grouped row leaves a ~220ms ghost editor in the DOM.
  await page.getByTestId('task-collapse').last().click();
}

const queueNames = (page: Page) => page.locator('[data-queue-row] .q-name').allTextContents();

test('queued tasks pre-empt the tiers in the draw and show their provenance', async ({ page }) => {
  await reset(page);
  await makeList(page, 'Plan');
  await addTask(page, 'shiny max thing');
  await addTask(page, 'planned first');
  await addTask(page, 'planned second');

  // Give the unqueued task MAX priority — the queue must still outrank it.
  await page.getByTestId(/^task-row-/).filter({ hasText: 'shiny max thing' }).first().click();
  await page.getByTestId('priority-max').last().click();
  await page.getByTestId('task-collapse').last().click();

  await queueByEditor(page, 'planned first');
  await queueByEditor(page, 'planned second');
  await page.getByTestId('back').click();

  // The home section lists them in queue order.
  await expect(page.getByTestId('queue-section')).toBeVisible();
  await expect.poll(() => queueNames(page)).toEqual(['planned first', 'planned second']);

  // The draw serves the queue top — deterministically, despite the max task.
  await page.getByTestId('big-button').click();
  await expect(page.getByTestId('draw-from-queue')).toBeVisible();
  await expect(page.getByTestId('draw-card')).toContainText('planned first');
});

test('"not now" on a queued draw moves the dice along the plan and leaves the task queued', async ({ page }) => {
  await reset(page);
  await makeList(page, 'Plan');
  await addTask(page, 'first thing');
  await addTask(page, 'second thing');
  await queueByEditor(page, 'first thing');
  await queueByEditor(page, 'second thing');
  await page.getByTestId('back').click();

  await page.getByTestId('big-button').click();
  await expect(page.getByTestId('draw-card')).toContainText('first thing');
  await page.getByTestId('draw-not-now').click();
  // The next in line is served…
  await expect(page.getByTestId('draw-card')).toContainText('second thing');
  // …and the skipped one is still in the queue, in its own place.
  await page.getByTestId('back').click();
  await expect.poll(() => queueNames(page)).toEqual(['first thing', 'second thing']);
  // Leaving and re-rolling must not serve the skipped task straight back.
  await page.getByTestId('big-button').click();
  await expect(page.getByTestId('draw-card')).toContainText('second thing');
  // Once the rest have had their turn, the skipped one comes round again.
  await page.getByTestId('draw-not-now').click();
  await page.getByTestId('back').click();
  await page.getByTestId('big-button').click();
  await expect(page.getByTestId('draw-card')).toContainText('first thing');
});

test('the queue reorders by grip-drag and the order is data', async ({ page }) => {
  await reset(page);
  await makeList(page, 'Plan');
  await addTask(page, 'alpha');
  await addTask(page, 'beta');
  await queueByEditor(page, 'alpha');
  await queueByEditor(page, 'beta');
  await page.getByTestId('back').click();
  await expect.poll(() => queueNames(page)).toEqual(['alpha', 'beta']);

  // Synthetic pointer events, same rationale as the custom-sort drag: real
  // mouse frames starve on CI runners while the flip reflow is mid-flight.
  const row = page.locator('[data-queue-row]').filter({ hasText: 'beta' });
  const id = (await row.getAttribute('data-queue-row'))!;
  await page.evaluate((taskId) => {
    const grip = document.querySelector(`[data-testid="queue-drag-${taskId}"]`)!;
    const g = grip.getBoundingClientRect();
    const first = document.querySelector('[data-queue-row]')!.getBoundingClientRect();
    const fire = (type: string, target: EventTarget, x: number, y: number) =>
      target.dispatchEvent(new PointerEvent(type, {
        bubbles: true, clientX: x, clientY: y, button: 0, pointerId: 1, pointerType: 'mouse',
      }));
    fire('pointerdown', grip, g.x + 4, g.y + 4);
    fire('pointermove', window, g.x + 4, g.y - 20);
    fire('pointermove', window, first.x + 40, first.y + 2);
    fire('pointermove', window, first.x + 40, first.y + 3);
    fire('pointerup', window, first.x + 40, first.y + 3);
  }, id);

  await expect.poll(() => queueNames(page)).toEqual(['beta', 'alpha']);
  await page.reload();
  await expect.poll(() => queueNames(page), { timeout: 4000 }).toEqual(['beta', 'alpha']);
});

test('check-off drains the queue; clear is two-tap and undoable', async ({ page }) => {
  await reset(page);
  await makeList(page, 'Plan');
  await addTask(page, 'one');
  await addTask(page, 'two');
  await queueByEditor(page, 'one');
  await queueByEditor(page, 'two');
  await page.getByTestId('back').click();

  // Completing from the queue removes the row (completion, not un-queueing).
  const oneRow = page.locator('[data-queue-row]').filter({ hasText: 'one' });
  const oneId = (await oneRow.getAttribute('data-queue-row'))!;
  await page.getByTestId(`queue-check-${oneId}`).click();
  await expect.poll(() => queueNames(page)).toEqual(['two']);

  // The ✕ un-queues without completing — the task is still in its list.
  const twoRow = page.locator('[data-queue-row]').filter({ hasText: 'two' });
  const twoId = (await twoRow.getAttribute('data-queue-row'))!;
  await page.getByTestId(`queue-remove-${twoId}`).click();
  await expect(page.getByTestId('queue-section')).toHaveCount(0);
  await page.getByTestId(/^list-row-/).first().click();
  await expect(page.getByTestId(/^task-row-/).filter({ hasText: 'two' })).toHaveCount(1);
  await page.getByTestId('back').click();

  // Clear: first tap arms, second clears, Cmd+Z brings the plan back.
  await page.getByTestId(/^list-row-/).first().click();
  await queueByEditor(page, 'two');
  await page.getByTestId('back').click();
  await expect(page.getByTestId('queue-section')).toBeVisible();
  await page.getByTestId('queue-clear').click();
  await expect(page.getByTestId('queue-clear')).toContainText('tap again');
  await page.getByTestId('queue-clear').click();
  await expect(page.getByTestId('queue-section')).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect(page.getByTestId('queue-section')).toBeVisible();
  await expect.poll(() => queueNames(page)).toEqual(['two']);
});

test('tapping a queued task opens its editor in place, so the plan can be worked down without leaving it', async ({ page }) => {
  await reset(page);
  await makeList(page, 'Plans');
  await addTask(page, 'first queued');
  await addTask(page, 'second queued');
  await queueByEditor(page, 'first queued');
  await queueByEditor(page, 'second queued');
  await page.getByTestId('back').click();

  await page.locator('[data-queue-row] .q-main').first().click();
  await expect(page.getByTestId('task-name-input')).toHaveValue('first queued');
  await expect(page.getByTestId('queue-section'), 'still on Home, in the queue').toBeVisible();

  // Edit in place: the rename sticks and the queue keeps its order.
  await page.getByTestId('task-name-input').fill('first, renamed');
  await page.getByTestId('task-name-input').press('Enter');
  await expect(page.getByTestId('task-name-input')).toHaveCount(0);
  await expect.poll(() => queueNames(page)).toEqual(['first, renamed', 'second queued']);

  // And straight on to the next one.
  await page.locator('[data-queue-row] .q-main').nth(1).click();
  await expect(page.getByTestId('task-name-input')).toHaveValue('second queued');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('task-name-input')).toHaveCount(0);
  await expect(page.getByTestId('queue-section')).toBeVisible();
});

test('a completed ritual leaves the day queue', async ({ page }) => {
  await reset(page);
  await makeList(page, 'Daily');
  await addTask(page, 'drink water');
  await page.getByTestId(/^task-row-/).filter({ hasText: 'drink water' }).first().click();
  await page.getByTestId('task-ritual-row').click();
  await page.getByTestId('ritual-from').fill('00:00');
  await page.getByTestId('ritual-to').fill('23:59');
  await page.getByTestId('ritual-save').click();
  await page.getByTestId('task-queue-toggle').last().click();
  await page.getByTestId('task-collapse').last().click();
  await page.getByTestId('back').click();

  const qRow = page.locator('[data-queue-row]').first();
  const id = (await qRow.getAttribute('data-queue-row'))!;
  await page.getByTestId(`queue-check-${id}`).click();
  // A ritual's row stays open (rituals stamp the day, they don't close), so
  // the queue held it forever (2026-08-19 report). Done for the day = the
  // plan is served; the row leaves the queue but survives in its list.
  await expect(page.getByTestId(`queue-row-${id}`)).toHaveCount(0);
  await page.getByTestId(/^list-row-/).first().click();
  await expect(page.getByText('drink water', { exact: true })).toBeVisible();
});

test('ticking a queued task celebrates like every other checkbox', async ({ page }) => {
  await reset(page);
  await makeList(page, 'Party');
  await addTask(page, 'the queued one');
  await queueByEditor(page, 'the queued one');
  await page.getByTestId('back').click();

  // The queue's checkbox finished in silence while list rows and the
  // current-task card both threw confetti (2026-08-22 report). Bursts are
  // drawn to a shared canvas, so the count is the only honest witness.
  const bursts = () => page.evaluate(
    () => (window as unknown as { __ocBurstsEmitted?: () => number }).__ocBurstsEmitted?.() ?? 0);
  // Wait for the row to EXIST before reading it: count()/getAttribute() don't
  // auto-wait, and home renders its queue a beat after the mirror loads.
  const row = page.locator('[data-queue-row]').first();
  await row.waitFor();
  const before = await bursts();
  const id = (await row.getAttribute('data-queue-row'))!;
  await page.getByTestId(`queue-check-${id}`).click();
  await expect.poll(bursts, { message: 'the queue throws confetti too' })
    .toBeGreaterThan(before);

  // …and the completion itself still lands, animation gate and all.
  await expect(page.getByTestId(`queue-row-${id}`)).toHaveCount(0);
  await page.getByTestId('completed-link').click();
  await expect(page.getByText('the queued one', { exact: true })).toBeVisible();
});

/** Pin the clock at 14:00 today so ritual windows are unambiguous. */
async function pinAfternoon(page: Page) {
  await page.clock.setFixedTime(new Date(new Date().setHours(14, 0, 0, 0)));
  await page.evaluate(() => (window as unknown as { __ocTickClock?: () => void }).__ocTickClock?.());
}

/** Turn the expanded row's task into a daily ritual for the given window. */
async function makeRitual(page: Page, name: string, from: string, to: string) {
  await page.getByText(name, { exact: true }).click();
  await page.getByTestId('task-ritual-row').click();
  await page.getByTestId('ritual-from').fill(from);
  await page.getByTestId('ritual-to').fill(to);
  await page.getByTestId('ritual-save').click();
  await expect(page.getByTestId('task-ritual-row')).toContainText('every day');
  await page.getByTestId('task-collapse').last().click();
}

test('the plan outranks a ritual whose window is open, and the ritual is next in line', async ({ page }) => {
  await reset(page);
  await pinAfternoon(page);
  await makeList(page, 'Day');
  await addTask(page, 'write the report');
  await addTask(page, 'eat lunch');
  await makeRitual(page, 'eat lunch', '12:00', '16:00'); // open at 14:00
  await queueByEditor(page, 'write the report');
  await page.getByTestId('back').click();

  // 2026-09-06 report: a dozen open ritual windows each cost a "not now"
  // before the queue surfaced. The plan comes first now, full stop.
  await page.getByTestId('big-button').click();
  await expect(page.getByTestId('draw-from-queue')).toBeVisible();
  await expect(page.getByTestId('draw-card')).toContainText('write the report');

  // Skipping the plan hands the turn to what is owed.
  await page.getByTestId('draw-not-now').click();
  await expect(page.getByTestId('draw-card')).toContainText('eat lunch');
});

test('a queued ritual is served even outside its window', async ({ page }) => {
  await reset(page);
  await pinAfternoon(page);
  await makeList(page, 'Day');
  await addTask(page, 'stretch');
  await makeRitual(page, 'stretch', '16:00', '17:00'); // closed at 14:00
  await queueByEditor(page, 'stretch');
  await page.getByTestId('back').click();

  // Outside its window a ritual is normally not a suggestion at all — but
  // queueing it by hand is the user overruling the window on purpose.
  await page.getByTestId('big-button').click();
  await expect(page.getByTestId('draw-from-queue')).toBeVisible();
  await expect(page.getByTestId('draw-card')).toContainText('stretch');
});

test('a ritual at MAX priority still beats the plan', async ({ page }) => {
  await reset(page);
  await pinAfternoon(page);
  await makeList(page, 'Day');
  await addTask(page, 'write the report');
  await addTask(page, 'take the meds');
  await makeRitual(page, 'take the meds', '12:00', '16:00');
  await page.getByText('take the meds', { exact: true }).click();
  await page.getByTestId('priority-max').last().click();
  await page.getByTestId('task-collapse').last().click();
  await queueByEditor(page, 'write the report');
  await page.getByTestId('back').click();

  // MAX on a ritual is the user saying "this one really is first".
  await page.getByTestId('big-button').click();
  await expect(page.getByTestId('draw-card')).toContainText('take the meds');
  await expect(page.getByTestId('draw-from-queue')).toHaveCount(0);
});

test('a "not today" on a queued task rests at the bottom, marked, and is back in its spot tomorrow', async ({ page }) => {
  await reset(page);
  await pinAfternoon(page);
  await makeList(page, 'Plan');
  await addTask(page, 'first');
  await addTask(page, 'second');
  await addTask(page, 'third');
  await queueByEditor(page, 'first');
  await queueByEditor(page, 'second');
  await queueByEditor(page, 'third');
  await page.getByTestId('back').click();
  await expect.poll(() => queueNames(page)).toEqual(['first', 'second', 'third']);

  // Snooze the top of the plan from the draw.
  await page.getByTestId('big-button').click();
  await expect(page.getByTestId('draw-card')).toContainText('first');
  await page.getByTestId('draw-not-today').click();
  await page.getByTestId('back').click();

  // 2026-09-07 ask: it used to sit there at #1 looking as if nothing had
  // happened. Now it rests at the bottom with a moon, out of the draw.
  await expect.poll(() => queueNames(page)).toEqual(['second', 'third', 'first']);
  const resting = page.locator('[data-queue-snoozed]');
  await expect(resting).toHaveCount(1);
  await expect(resting).toContainText('first');
  await expect(page.getByTestId(/^queue-snoozed-/)).toHaveCount(1);

  // The rollover lifts the snooze and the stored order was never touched.
  const tomorrow = new Date(Date.now() + 24 * 3600_000);
  tomorrow.setHours(6, 0, 0, 0);
  await page.clock.setFixedTime(tomorrow);
  await page.evaluate(() => (window as unknown as { __ocTickClock?: () => void }).__ocTickClock?.());
  await expect.poll(() => queueNames(page)).toEqual(['first', 'second', 'third']);
  await expect(page.locator('[data-queue-snoozed]')).toHaveCount(0);
});

test('a long queue loads the rest as you scroll, and its last row can be dragged', async ({ page }) => {
  await reset(page);
  await makeList(page, 'Many');
  await page.getByTestId('back').click();
  const listId = (await page.getByTestId(/^list-row-/).first().getAttribute('data-testid'))!
    .replace('list-row-', '');

  // 200 queued tasks straight into IndexedDB: well past the first page of 80.
  const ids = Array.from({ length: 200 }, (_, i) => `q${i}`);
  await page.evaluate(({ listId, ids }) => new Promise<void>((resolve, reject) => {
    const req = indexedDB.open('organizedchaos');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const tx = req.result.transaction(['tasks', 'kv'], 'readwrite');
      const now = Date.now();
      for (const id of ids) {
        tx.objectStore('tasks').put({
          id, listId, name: `quick ${id}`, notes: '', tagIds: [], priority: 'medium',
          inProgress: false, createdAt: now, updatedAt: now, deleted: false,
        });
      }
      tx.objectStore('kv').put({ key: 'dayQueue', value: { data: ids, updatedAt: now } });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    };
  }), { listId, ids });
  await page.reload();
  await expect(page.getByTestId('queue-section')).toContainText('· 200');

  // Scrolling toward the end mounts the next page until none is left.
  const more = page.getByTestId('queue-more');
  await expect(more).toBeVisible();
  await expect.poll(async () => {
    if (await more.count()) await more.scrollIntoViewIfNeeded().catch(() => {});
    return more.count();
  }, { timeout: 10_000 }).toBe(0);
  await expect(page.getByTestId('queue-row-q199')).toBeVisible();

  // The last row drags like any other: move it above the one before it.
  await page.evaluate(() => {
    const grip = document.querySelector('[data-testid="queue-drag-q199"]')!;
    const g = grip.getBoundingClientRect();
    const above = document.querySelector('[data-queue-row="q198"]')!.getBoundingClientRect();
    const fire = (type: string, target: EventTarget, x: number, y: number) =>
      target.dispatchEvent(new PointerEvent(type, {
        bubbles: true, clientX: x, clientY: y, button: 0, pointerId: 1, pointerType: 'mouse',
      }));
    fire('pointerdown', grip, g.x + 4, g.y + 4);
    fire('pointermove', window, g.x + 4, g.y - 10);
    fire('pointermove', window, above.x + 40, above.y + 2);
    fire('pointermove', window, above.x + 40, above.y + 3);
    fire('pointerup', window, above.x + 40, above.y + 3);
  });
  const storedTail = () => page.evaluate(() => new Promise<string[]>((resolve) => {
    const req = indexedDB.open('organizedchaos');
    req.onsuccess = () => {
      const get = req.result.transaction('kv').objectStore('kv').get('dayQueue');
      get.onsuccess = () => resolve((get.result?.value?.data ?? []).slice(-2));
    };
  }));
  await expect.poll(storedTail).toEqual(['q199', 'q198']);
});
