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

/** Pin the page clock (no reload afterwards — webkit loses mocks) and poke
    the app's shared clock to re-read the mocked date. */
async function pinClock(page: import('@playwright/test').Page, date: Date) {
  await page.clock.setFixedTime(date);
  await page.evaluate(() => (window as unknown as { __ocTickClock?: () => void }).__ocTickClock?.());
}

test('before December, Wrapped is a sealed teaser with a countdown', async ({ page }) => {
  // Pin to a mid-July noon so the test says the same thing in any real month.
  await pinClock(page, new Date(new Date().getFullYear(), 6, 15, 12, 0));

  await page.getByTestId('stats-strip').click();
  await page.getByTestId('stats-wrapped-link').click();

  const teaser = page.getByTestId('wrapped-teaser');
  await expect(teaser).toContainText('so far');
  await expect(teaser).toContainText('December 1st');
  await expect(page.getByTestId('wrapped-hero')).toHaveCount(0); // sealed
});

test('in December, Wrapped opens with the year in superlatives', async ({ page }) => {
  await pinClock(page, new Date(new Date().getFullYear(), 11, 15, 12, 0));

  await page.getByTestId('new-list').click();
  await page.getByTestId('new-list-input').fill('Year of Doing');
  await page.getByTestId('new-list-input').press('Enter');
  for (const name of ['shipped the app', 'learned the banjo']) {
    await page.getByTestId('new-task').click();
    await page.getByTestId('task-name-input').fill(name);
    await page.getByTestId('task-collapse').click();
  }
  const rows = page.getByTestId(/^task-row-/);
  for (let i = 0; i < 2; i++) {
    const id = (await rows.first().getAttribute('data-testid'))!.replace('task-row-', '');
    await page.getByTestId(`task-check-${id}`).click();
    await expect(page.getByTestId(`task-row-${id}`)).toHaveCount(0);
  }
  await page.getByTestId('back').click();

  await page.getByTestId('stats-strip').click();
  await page.getByTestId('stats-wrapped-link').click();

  await expect(page.getByTestId('wrapped-hero')).toContainText('2');
  await expect(page.getByTestId('wrapped-hero')).toContainText('things finished');
  await expect(page.getByTestId('wrapped-months')).toBeVisible();
  const wins = page.getByTestId('wrapped-wins');
  await expect(wins).toContainText('Year of Doing');
  await expect(wins).toContainText('shipped the app');
  await expect(wins).toContainText('learned the banjo');
  await expect(page.getByTestId('wrapped-teaser')).toHaveCount(0); // unsealed

  // Back lands on stats.
  await page.getByTestId('back').click();
  await expect(page.getByTestId('stats-estimate')).toBeVisible();
});

test('a full year gets its words, its habits, its rhythm and where it started (2026-12-01 ask)', async ({ page }) => {
  const year = new Date().getFullYear();
  await pinClock(page, new Date(year, 11, 15, 12, 0));
  await page.getByTestId('new-list').click();
  await page.getByTestId('new-list-input').fill('Hobbies');
  await page.getByTestId('new-list-input').press('Enter');
  await page.getByTestId('back').click();
  const listId = (await page.getByTestId(/^list-row-/).first().getAttribute('data-testid'))!.replace('list-row-', '');
  await page.evaluate(({ listId, year }) => new Promise<void>((resolve, reject) => {
    const req = indexedDB.open('organizedchaos');
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const tx = req.result.transaction('tasks', 'readwrite');
      const put = (id: string, name: string, month: number, day: number, priority = 'medium') => {
        const at = new Date(year, month, day, 10).getTime();
        tx.objectStore('tasks').put({ id, listId, name, notes: '', tagIds: [], priority, inProgress: false,
          createdAt: at - 1000, updatedAt: at, completedAt: at, deleted: false });
      };
      for (let d = 1; d <= 6; d++) put(`water-${d}`, 'Drink water', 5, d, 'max');
      put('g1', 'restring the guitar', 1, 3);
      put('g2', 'learn a guitar song', 2, 3);
      put('g3', 'guitar shopping', 3, 3);
      put('first', 'the very first thing', 0, 5);
      tx.oncomplete = () => { req.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }), { listId, year });
  await page.reload();
  await pinClock(page, new Date(year, 11, 15, 12, 0));
  await page.getByTestId('stats-strip').click();
  await page.getByTestId('stats-wrapped-link').click();

  const top = page.getByTestId('wrapped-list-0');
  await expect(top).toContainText('Hobbies');
  // The max-priority habit used to fill every slot. One-offs come first
  // now, and with four of them the habit lives under "on repeat" instead.
  await expect(top.getByRole('listitem')).toHaveCount(3);
  await expect(top.getByText('Drink water')).toHaveCount(0);
  await expect(page.getByTestId('wrapped-repeat')).toContainText('Drink water ×6');
  await expect(page.getByTestId('wrapped-words')).toContainText('guitar ×3');
  await expect(page.getByTestId('wrapped-rhythm')).toContainText('power hour');
  await expect(page.getByTestId('wrapped-first')).toContainText('the very first thing');
});
