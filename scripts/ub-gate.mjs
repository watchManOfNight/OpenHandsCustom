#!/usr/bin/env node
// ub-mode gate: the deterministic checks from the ub-mode skill, scoped to the
// files this branch actually touches.
//
//   node scripts/ub-gate.mjs            CRAP < 10 + duplication on changed src files
//   node scripts/ub-gate.mjs mutate     same file selection, mutation testing
//
// Coverage comes from whatever report is on disk; run `npm run test:coverage`
// (or the `ub cov` wrapper) first, otherwise CRAP is reported with N/A coverage
// and only complexity is checked. This script always says which report it used
// and how old it is, because a score without a timestamp is not evidence.
//
// The tools are unclebob/{crapper,dryer,mutator}. Set UB_TOOLS to the directory
// holding those checkouts (default: ~/tools). A missing tool is reported and
// skipped, so the gate never fails on a machine without them.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import process from "node:process";

import { describe, loadBaseline, parseEntries, partition } from "./gates/crap-debt.mjs";
import { describeAge, readCoverageState } from "./gates/coverage.mjs";

const CRAP_THRESHOLD = 10;
const REPO_ROOT = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  encoding: "utf8",
}).trim();
const TOOLS = process.env.UB_TOOLS ?? path.join(homedir(), "tools");
// A missing tool is normally a warning, because the gate must not fail on a
// machine that never installed it. Blocking CRAP sets this, where a silent skip
// would report success for a check that never ran.
const REQUIRE_TOOLS = process.env.UB_GATE_REQUIRE_TOOLS === "1";
const SOURCE_FILE = /^src\/.*\.(ts|tsx)$/;
const TEST_FILE = /\.(test|spec)\.tsx?$|__tests__\//;
// `npm run test:coverage` writes the first one; crapper writes the second when
// it has to produce coverage itself. Either can be what a score was made from.
const REPORT_CANDIDATES = ["coverage/lcov.info", "target/coverage/typescript/lcov.info"];
// Recorded technical debt: see the note inside the file for the rules.
const BASELINE_FILE = path.join(import.meta.dirname, "gates", "crap-baseline.json");
const CRAP_EDN = path.join(".metrics", "crap.edn");

function git(args) {
  return execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
}

/** Source files this branch adds or edits, tests excluded. */
function changedSources() {
  // The base matters: `git diff HEAD` is empty in a clean CI checkout, so the gate
  // would analyse nothing and pass. Compare against the branch point instead.
  const base = process.env.UB_GATE_BASE ?? "origin/main";
  const hasBase = spawnSync("git", ["rev-parse", "--verify", "--quiet", base], {
    cwd: REPO_ROOT,
  }).status === 0;
  if (!hasBase) {
    console.warn(`ub-gate: base ${base} not found, falling back to HEAD (CI must fetch it)`);
  }
  const changed = new Set([
    ...git(["diff", "--name-only", "--diff-filter=ACMR", hasBase ? base : "HEAD"]),
    ...git(["ls-files", "--others", "--exclude-standard"]),
  ]);
  return [...changed]
    .filter((file) => SOURCE_FILE.test(file) && !TEST_FILE.test(file))
    .sort();
}

function tool(name) {
  const binary = path.join(TOOLS, name, name);
  if (existsSync(binary)) return binary;
  console.warn(`ub-gate: ${name} not found at ${binary} — skipping`);
  return null;
}

function run(binary, args) {
  const result = spawnSync(binary, args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  process.stdout.write(result.stdout ?? "");
  process.stderr.write(result.stderr ?? "");
  return result.status ?? 1;
}

/** The report a CRAP score would be computed from, or a missing placeholder. */
function resolveReport(files) {
  for (const candidate of REPORT_CANDIDATES) {
    const state = readCoverageState({
      lcovPath: path.join(REPO_ROOT, candidate),
      sourcePaths: files.map((file) => path.join(REPO_ROOT, file)),
    });
    if (state.exists) return state;
  }
  return {
    path: path.join(REPO_ROOT, REPORT_CANDIDATES[0]),
    exists: false,
    stale: false,
    ageSeconds: null,
    mtimeMs: null,
  };
}

const SCORED_ZERO = /will score 0%/;

/**
 * crapper prints "TypeScript coverage exited N ... will score 0%" whenever the
 * test run exits non-zero, but it passes --coverage.reportOnFailure, so the
 * report is still written and still parsed. On a branch that carries a
 * known-red case that warning is simply wrong, and it sends whoever reads it
 * after the wrong problem.
 *
 * The claim is only contradicted for a report this run produced (`runStartedAt`),
 * because a leftover report from an earlier run that this one never replaced
 * would make "it was written and used" a lie of its own. Returns null when the
 * tool made no such claim.
 */
export function explainCoverage({ output, report, runStartedAt = 0 }) {
  if (!SCORED_ZERO.test(output)) return null;

  const writtenByThisRun = report.exists && report.mtimeMs !== null && report.mtimeMs >= runStartedAt;
  if (!writtenByThisRun) {
    return {
      verdict: "confirmed",
      message:
        "ub-gate: no coverage report from this run survived it, so the scores above come from complexity alone. Run `npm run test:coverage` before trusting them.",
    };
  }

  // States only what is observable: the non-zero exit is the test run's, and a
  // report was written anyway. It deliberately does not claim the scores were
  // computed from that file, because a concurrent coverage run could be the one
  // that produced it.
  return {
    verdict: "misleading",
    message: `ub-gate: the "will score 0%" warning above reports a non-zero test exit, not lost coverage: ${path.relative(REPO_ROOT, report.path)} was written ${describeAge(report.ageSeconds)}. Find the failing test first.`,
  };
}

/** Score the offenders against the recorded debt, or null when there is no report to read. */
function recordedDebt() {
  let edn;
  try {
    edn = readFileSync(path.join(REPO_ROOT, CRAP_EDN), "utf8");
  } catch {
    return null;
  }
  const entries = parseEntries(edn);
  if (entries.length === 0) return null;

  const result = partition({ entries, baseline: loadBaseline(BASELINE_FILE), threshold: CRAP_THRESHOLD });
  for (const line of describe(result, {
    threshold: CRAP_THRESHOLD,
    baselinePath: path.relative(REPO_ROOT, BASELINE_FILE),
  })) {
    console.log(line);
  }
  return result;
}

function crap(files) {
  const binary = tool("crapper");
  if (!binary) return REQUIRE_TOOLS ? 1 : 0;

  const before = resolveReport(files);
  const args = ["--threshold", String(CRAP_THRESHOLD)];
  if (before.exists) {
    args.push("--use-existing-coverage");
    console.log(`ub-gate: CRAP against ${path.relative(REPO_ROOT, before.path)} (${describeAge(before.ageSeconds)})`);
    if (before.stale) {
      console.warn(
        "ub-gate: that report is older than a changed source, so these scores describe the tree before that edit. Run `npm run test:coverage` again.",
      );
    }
  } else {
    console.log(
      "ub-gate: no coverage report on disk, so crapper produces its own by running the test suite here; that takes minutes.",
    );
  }

  const runStartedAt = Date.now();
  const result = spawnSync(binary, [...args, ...files], { cwd: REPO_ROOT, encoding: "utf8" });
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  const status = result.status ?? 1;

  const correction = explainCoverage({
    output: `${stdout}${stderr}`,
    report: resolveReport(files),
    runStartedAt,
  });
  if (correction) console.warn(correction.message);

  const debt = recordedDebt();

  // crapper exits 2 when the worst score is over the threshold.
  if (status === 2) {
    if (debt === null) {
      // Without the entries nothing can be matched against the recorded debt, and
      // reporting success would be reporting on a check that did not happen.
      console.error(
        `ub-gate: coverage is over CRAP ${CRAP_THRESHOLD} but ${CRAP_EDN} could not be read, so no debt can be verified. Failing closed.`,
      );
      return 1;
    }
    const unrecorded = debt.unexpected.length;
    const grown = debt.grown.length;
    if (unrecorded > 0 || grown > 0) {
      console.error(
        `ub-gate: ${unrecorded} unrecorded and ${grown} grown function(s) over CRAP ${CRAP_THRESHOLD}. Split the function, cover it, or record the debt with a reason in ${path.relative(REPO_ROOT, BASELINE_FILE)}.`,
      );
      return 1;
    }
    console.log(
      `ub-gate: every function over CRAP ${CRAP_THRESHOLD} is recorded debt in ${path.relative(REPO_ROOT, BASELINE_FILE)}; nothing new was added.`,
    );
    return 0;
  }
  return status === 0 ? 0 : 1;
}

function duplicate(files) {
  const binary = tool("dryer");
  if (!binary) return 0;
  run(binary, files);
  return 0;
}

function mutate(files) {
  const binary = tool("mutator");
  if (!binary) return REQUIRE_TOOLS ? 1 : 0;
  // One file at a time, so the test command stays scoped to that file's tests.
  for (const file of files) {
    const base = path.basename(file).replace(/\.tsx?$/, "");
    const tests = git([
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      `src/**/${base}.test.ts`,
      `src/**/${base}.test.tsx`,
      `__tests__/**/${base}.test.ts`,
      `__tests__/**/${base}.test.tsx`,
    ]);
    if (tests.length === 0) {
      console.warn(`ub-gate: no test file named ${base}.test.ts — skipping`);
      continue;
    }
    const status = run(binary, [
      "--use-existing-coverage",
      "--test-command",
      `npx vitest run ${tests.join(" ")}`,
      file,
    ]);
    if (status === 3) {
      console.error(`ub-gate: surviving mutants in ${file}`);
      return 1;
    }
  }
  return 0;
}

function main(argv) {
  const files = changedSources();
  if (files.length === 0) {
    console.log("ub-gate: no changed source files");
    return 0;
  }
  console.log(`ub-gate: ${files.length} changed source files`);

  if (argv[0] === "mutate") return mutate(files);

  const failed = crap(files) !== 0;
  duplicate(files);
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = main(process.argv.slice(2));
}
