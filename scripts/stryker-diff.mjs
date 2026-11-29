#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const EXCLUDED_DIRECTORY =
  /(^|\/)(__tests__|tests?|fixtures|__fixtures__|snapshots|__snapshots__|generated|mocks|dev)(\/|$)/;
const EXCLUDED_FILE = /\.(test|spec|d|gen|generated)\.(ts|tsx)$/;

const DEFAULT_BATCH_SIZE = 3;
// The nightly job allows 60 minutes end to end. A measured 0.8s per mutant on 11
// workers is roughly 2.3s on the 4-worker CI runner, so 1600 mutants cannot fit;
// this budget is what keeps the leg finite instead of hitting the job timeout.
const DEFAULT_BUDGET_MS = 35 * 60 * 1000;

function positiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function batchSize() {
  return positiveInteger(process.env.STRYKER_BATCH_SIZE, DEFAULT_BATCH_SIZE);
}

function budgetMs() {
  return positiveInteger(process.env.STRYKER_BUDGET_MS, DEFAULT_BUDGET_MS);
}

function minutes(ms) {
  return Math.round(ms / 60000);
}

function chunk(items, size) {
  const batches = [];
  for (let index = 0; index < items.length; index += size) {
    batches.push(items.slice(index, index + size));
  }
  return batches;
}

function isProductionTypeScript(file) {
  const normalized = file.replaceAll("\\", "/");
  return (
    /^src\/.+\.(ts|tsx)$/.test(normalized) &&
    !EXCLUDED_DIRECTORY.test(normalized) &&
    !EXCLUDED_FILE.test(normalized)
  );
}

/**
 * @typedef {object} ProcessResult
 * @property {Error | undefined} [error]
 * @property {number | null} status
 * @property {string | null} stderr
 * @property {string | null} stdout
 */

/**
 * @typedef {object} Dependencies
 * @property {(command: string, args: readonly string[], options?: import("node:child_process").SpawnSyncOptions) => ProcessResult} spawn
 * @property {(message: string) => void} writeError
 * @property {(message: string) => void} writeOutput
 * @property {() => number} now
 */

// Stryker disable all: the real process adapter is verified by the CLI
// subprocess smoke test, which Vitest cannot attribute to the parent process.
/** @type {Dependencies} */
const defaultDependencies = {
  spawn(command, args, options) {
    const result = spawnSync(command, [...args], options);
    return {
      error: result.error,
      status: result.status,
      stderr: result.stderr?.toString() ?? null,
      stdout: result.stdout?.toString() ?? null,
    };
  },
  writeError(message) {
    process.stderr.write(message);
  },
  writeOutput(message) {
    process.stdout.write(message);
  },
  now() {
    return Date.now();
  },
};
// Stryker restore all

/**
 * Run mutation testing against production TypeScript files changed from a base
 * git ref. The dependency parameter keeps the process boundary observable in
 * tests while the command-line behavior remains the public API.
 *
 * @param {string[]} argv
 * @param {Partial<Dependencies>} [overrides]
 * @returns {number}
 */
export function main(argv, overrides = {}) {
  const dependencies = { ...defaultDependencies, ...overrides };
  const baseRef = argv[0] ?? "main";
  const deadline = dependencies.now() + budgetMs();
  const gitArgs = [
    "diff",
    "--name-only",
    "--diff-filter=ACMRTUXB",
    `${baseRef}...HEAD`,
  ];
  const gitResult = dependencies.spawn("git", gitArgs, {
    encoding: "utf8",
    windowsHide: true,
  });

  if (gitResult.error || gitResult.status !== 0) {
    const detail =
      gitResult.stderr || gitResult.error?.message || "unknown error";
    dependencies.writeError(
      `Unable to determine changed files against ${baseRef}: ${detail.trim()}\n`,
    );
    return gitResult.status ?? 1;
  }

  const mutationTargets = gitResult.stdout
    .split(/\r?\n/u)
    .filter(isProductionTypeScript);

  if (mutationTargets.length === 0) {
    dependencies.writeOutput(
      `No changed production files to mutate against ${baseRef}.\n`,
    );
    return 0;
  }

  const strykerCliPath = fileURLToPath(
    new URL(
      "../node_modules/@stryker-mutator/core/bin/stryker.js",
      import.meta.url,
    ),
  );

  // One Stryker invocation per small batch. The whole list in one call made the
  // dry run execute the union of every related test: for 17 changed files that
  // exceeded Stryker's dry-run limit and the run aborted before scoring a single
  // mutant. A batch keeps the dry run proportional to the batch, and the budget
  // below keeps the total finite on a 4-worker CI runner.
  const batches = chunk(mutationTargets, batchSize());
  const skipped = [];
  const failed = [];
  let scored = 0;

  for (const [index, batch] of batches.entries()) {
    if (dependencies.now() >= deadline) {
      skipped.push(...batches.slice(index).flat());
      break;
    }

    const strykerResult = dependencies.spawn(
      process.execPath,
      [strykerCliPath, "run", "--mutate", batch.join(",")],
      { encoding: "utf8", windowsHide: true },
    );

    if (strykerResult.error) {
      dependencies.writeError(
        `Unable to start Stryker: ${strykerResult.error.message}\n`,
      );
      return 1;
    }
    dependencies.writeOutput(strykerResult.stdout ?? "");
    if (strykerResult.stderr) dependencies.writeError(strykerResult.stderr);

    if (strykerResult.status !== 0) {
      // Keep going: one batch failing (a dry run over a suite that is red in
      // this environment, say) should not cost the score of every batch after
      // it. It is recorded, named, and turned into a non-zero status below.
      failed.push({
        files: batch,
        status: strykerResult.status ?? 1,
      });
      dependencies.writeError(
        `Stryker failed while mutating ${batch.join(", ")} (status ${strykerResult.status ?? "unknown"}); continuing with the next batch.\n`,
      );
      continue;
    }
    scored += batch.length;
  }

  if (skipped.length > 0) {
    dependencies.writeOutput(
      `Mutation budget of ${minutes(budgetMs())}m exhausted: scored ${scored} of ${mutationTargets.length} file(s) and skipped ${skipped.join(", ")}. Raise STRYKER_BUDGET_MS or narrow the change to score them.\n`,
    );
  }

  if (failed.length > 0) {
    const files = failed.flatMap((batch) => batch.files);
    dependencies.writeError(
      `${failed.length} batch(es) produced no score, covering ${files.join(", ")}.\n`,
    );
    return failed[0].status;
  }

  return 0;
}

// Stryker disable all: the CLI guard is verified by a real subprocess test,
// which the Vitest runner cannot attribute to the mutated parent process.
const isMainModule =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  process.exitCode = main(process.argv.slice(2));
}
// Stryker restore all
