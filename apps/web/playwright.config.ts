import { defineConfig, devices } from "@playwright/test";

const PORT = 3460;
const desktop = { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 800 } };

/**
 * End-to-end tests against a production build. Locally they use the installed
 * Google Chrome (no browser download); CI installs Playwright's Chromium.
 */
export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  // Each test runs a simulation that wants a core of its own: more workers than this
  // starve one another and time out on a busy machine.
  workers: 3,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: `http://localhost:${PORT}`,
    channel: process.env.CI ? undefined : "chrome",
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "desktop",
      use: desktop,
      testIgnore: /(mobile|examples-sweep)\.spec\.ts/,
    },
    { name: "mobile", use: { ...devices["Pixel 7"] }, testMatch: /mobile\.spec\.ts/ },
    // Every example opened and run (`npm run e2e:sweep`): slow, so only with SWEEP=1.
    ...(process.env.SWEEP
      ? [
          // Twice the pixels, so part labels stay legible in the contact sheet.
          { name: "sweep", use: { ...desktop, deviceScaleFactor: 2 }, testMatch: /examples-sweep\.spec\.ts/ },
        ]
      : []),
  ],
  webServer: {
    command: `npx next start -p ${PORT}`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
