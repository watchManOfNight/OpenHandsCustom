import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";
import { defineBddConfig } from "playwright-bdd";

/**
 * Hosts without the NSS/ALSA runtime libs (no root to run
 * `playwright install-deps`) can extract them to a user-level prefix; pick
 * that up automatically so `npm run test:bdd` works out of the box.
 * See README of this suite in the terminal.feature header comment.
 */
const userLibDir = `${process.env.HOME}/.local/share/playwright-deps/usr/lib/x86_64-linux-gnu`;
if (existsSync(userLibDir)) {
  process.env.LD_LIBRARY_PATH = [userLibDir, process.env.LD_LIBRARY_PATH]
    .filter(Boolean)
    .join(":");
}

/**
 * BDD (Gherkin) layer on top of the existing Playwright setup.
 *
 * Run with:  npx bddgen && npx playwright test --config=playwright.bdd.config.ts
 * (or `npm run test:bdd`, which does both).
 *
 * Kept separate from `playwright.config.ts` so the plain E2E suites are
 * untouched and `testDir` stays free of generated spec files.
 */
const testDir = defineBddConfig({
  features: "tests/bdd/features/**/*.feature",
  steps: "tests/bdd/steps/**/*.ts",
  outputDir: "tests/bdd/.features-gen",
});

export default defineConfig({
  testDir,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [
    ["list"],
    ["html", { outputFolder: "tests/bdd/report", open: "never" }],
  ],

  use: {
    baseURL: "http://localhost:3001/",
    trace: "on-first-retry",
    // The sandbox terminal socket is faked per-test; keep any stray TLS
    // handshake (proxy deployments) from breaking the run.
    ignoreHTTPSErrors: true,
  },

  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],

  webServer: {
    command: "npm run dev:mock -- --port 3001",
    url: "http://localhost:3001/",
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
});
