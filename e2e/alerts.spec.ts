import { expect, test, type Page } from '@playwright/test';

/** Requests the app sends to a stand-in alarm Worker. */
async function stubWorker(page: Page) {
  const bodies: Array<Record<string, unknown>> = [];
  await page.route('https://alarm.test/**', async (route) => {
    bodies.push(JSON.parse(route.request().postData() ?? '{}'));
    await route.fulfill({ status: 200, body: 'ok' });
  });
  return bodies;
}

/** Point the app at the stand-in Worker. */
async function configureWorker(page: Page, browserName: string) {
  // Settings shows the Worker fields only where web push exists, and the
  // simulated iPhone is not an installed app, so it has none. What is tested
  // here does not depend on the browser.
  test.skip(browserName === 'webkit', 'no web push outside an installed iPhone app');
  await page.goto('./#/settings');
  await page.getByTestId('alarm-url').fill('https://alarm.test');
  await page.getByTestId('alarm-url').blur();
  await page.getByTestId('alarm-secret').fill('test-only-secret');
  await page.getByTestId('alarm-secret').blur();
  await page.goto('./');
}

test.beforeEach(async ({ page }) => {
  await page.goto('./');
  await page.evaluate(() => new Promise<void>((resolve) => {
    const req = indexedDB.deleteDatabase('organizedchaos');
    req.onsuccess = req.onerror = req.onblocked = () => resolve();
  }));
  await page.reload();
  await page.getByTestId('new-list').waitFor();
});

test('an alert set in the editor reaches the Worker, and finishing the task takes it back', async ({ page, browserName }) => {
  const bodies = await stubWorker(page);
  await configureWorker(page, browserName);

  await page.getByTestId('new-list').click();
  await page.getByTestId('new-list-input').fill('Yard');
  await page.getByTestId('new-list-input').press('Enter');
  await page.getByTestId('new-task').click();
  await page.getByTestId('task-name-input').fill('water plants');
  await page.getByTestId('task-name-input').blur();
  await expect(page.getByTestId('alert-workerless')).toHaveCount(0);

  await page.getByTestId('alert-add').click();
  await expect(page.getByTestId('alert-row-0')).toBeVisible();
  await expect(page.getByTestId('alert-time-0')).toHaveValue('18:00');
  await page.getByTestId('alert-preset-0').selectOption({ index: 2 });
  await expect(page.getByTestId('alert-text-0')).toHaveValue('Did you remember {task}?');

  const id = (await page.getByTestId(/^task-row-/).first().getAttribute('data-testid'))!.replace('task-row-', '');
  await expect.poll(() => bodies.filter((b) => b.action === 'put').at(-1)).toMatchObject({
    kind: 'alert', taskId: id, action: 'put',
    spec: { alerts: [{ at: '18:00', body: 'Did you remember water plants?' }], settled: [] },
  });

  await page.getByTestId('alert-mode-0').click();
  await expect(page.getByTestId('alert-mode-0')).toHaveText('once');
  await expect(page.getByTestId('alert-date-0')).toBeVisible();

  await page.getByTestId('task-collapse').click();
  await page.getByTestId(`task-check-${id}`).click();
  await expect.poll(() => bodies.at(-1)).toEqual({ kind: 'alert', taskId: id, action: 'remove' });
});

test('removing the last alert takes it back too', async ({ page, browserName }) => {
  const bodies = await stubWorker(page);
  await configureWorker(page, browserName);

  await page.getByTestId('new-list').click();
  await page.getByTestId('new-list-input').fill('Yard');
  await page.getByTestId('new-list-input').press('Enter');
  await page.getByTestId('new-task').click();
  await page.getByTestId('task-name-input').fill('rake leaves');
  await page.getByTestId('alert-add').click();
  await expect.poll(() => bodies.some((b) => b.action === 'put')).toBe(true);

  await page.getByTestId('alert-add').click();
  await page.getByTestId('alert-add').click();
  await expect(page.getByTestId('alert-add'), 'three is the most a task takes').toHaveCount(0);
  for (let i = 0; i < 3; i += 1) await page.getByTestId('alert-remove-0').click();
  await expect(page.getByTestId(/^alert-row-/)).toHaveCount(0);
  await expect.poll(() => bodies.at(-1)?.action).toBe('remove');
});

test('without a Worker, the editor says where alerts come from', async ({ page }) => {
  await page.getByTestId('new-list').click();
  await page.getByTestId('new-list-input').fill('Yard');
  await page.getByTestId('new-list-input').press('Enter');
  await page.getByTestId('new-task').click();
  await page.getByTestId('task-name-input').fill('rake leaves');
  await page.getByTestId('alert-add').click();
  await expect(page.getByTestId('alert-workerless')).toBeVisible();
});
