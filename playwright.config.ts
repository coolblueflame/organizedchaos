import { defineConfig, devices } from '@playwright/test';

/**
 * E2E runs against the production build via `vite preview` — closest thing to
 * what GitHub Pages serves, including the /organizedchaos/ base path.
 * Locally we exercise chromium AND an iPhone-sized webkit (the real target);
 * CI runs chromium only (see .github/workflows/deploy.yml).
 */
/**
 * A port of this suite's own rather than Vite's default 4173, which another
 * project's preview on the same machine may hold: Playwright would wait on
 * that server's 404s until it timed out. --strictPort makes a clash fail at
 * once instead of Vite quietly moving to a port nothing is watching.
 */
const PORT = 4319;

export default defineConfig({
  testDir: 'e2e',
  webServer: {
    command: `npm run build && npm run preview -- --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/organizedchaos/`,
    reuseExistingServer: !process.env.CI,
  },
  use: {
    baseURL: `http://localhost:${PORT}/organizedchaos/`,
    // The SW would swallow route-stubbed requests (webkit can't intercept
    // SW-originated fetches). pwa.spec re-enables it explicitly.
    serviceWorkers: 'block',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'webkit', use: { ...devices['iPhone 15'] } },
  ],
});
