// @ts-check

/** @type {import("@stryker-mutator/api/core").PartialStrykerOptions} */
const config = {
  testRunner: "vitest",
  mutate: [
    "src/**/*.{ts,tsx}",
    "!src/**/*.{test,spec}.{ts,tsx}",
    "!src/**/__tests__/**",
    "!src/**/*.d.ts",
    "!src/**/*.types.ts",
    "!src/**/*.{gen,generated}.{ts,tsx}",
    "!src/i18n/declaration.ts",
    "!src/{fixtures,mocks,dev}/**",
  ],
  vitest: {
    configFile: "vite.config.ts",
    related: true,
  },
  // Stryker's default dry-run cap is 5 minutes. `test:mutation:diff` mutates every
  // file changed since the base ref in one invocation, so the dry run has to run
  // the union of every related test — measured at over 5 minutes for 17 changed
  // files in the nightly, which aborted the run before a single mutant was scored.
  // The mutation run itself is the expensive part (measured: ~0.8s per mutant,
  // ~2 minutes for a 154-mutant file), so this is headroom for the dry run, not a
  // claim that a whole-repo run fits.
  dryRunTimeoutMinutes: 15,
};

export default config;
