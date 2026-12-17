import { expect, type Page } from '@playwright/test';

/**
 * Sets a ritual's first window and proves the form holds exactly that.
 *
 * Playwright's WebKit on Windows has no `time` input and shows a text box
 * instead. There, leaving "from" is what fires its change, and the form answers
 * by moving "until" an hour after it. A fill of "until" that takes focus from
 * "from" is therefore interrupted halfway and APPENDS: "01:0023:59". Leaving
 * "from" first keeps the two apart on every browser.
 *
 * @param page The page with the ritual form open.
 * @param from Start, "HH:MM".
 * @param to End, "HH:MM".
 */
export async function setRitualTimes(page: Page, from: string, to: string): Promise<void> {
  const start = page.getByTestId('ritual-from');
  const end = page.getByTestId('ritual-to');
  await start.fill(from);
  await start.blur();
  await end.fill(to);
  await expect(start).toHaveValue(from);
  await expect(end).toHaveValue(to);
}
