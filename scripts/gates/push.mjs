#!/usr/bin/env node
// Pre-push gate: the cheap proof that the change is not obviously broken.
// Budget is 60 seconds. Anything slower belongs in CI, because a slow hook gets
// bypassed with --no-verify and then protects nothing.
//
//   1. typecheck             (tsc --noEmit, ~3s here)
//   2. affected unit tests   (vitest related on the changed files only)
//   3. CRAP on changed src   (scripts/ub-gate.mjs; skipped without fresh coverage)
//
// Usage: node scripts/gates/push.mjs [--base origin/main]
// Set PUSH_GATE_SKIP=1 to bypass deliberately, and say so in the commit message.
//
// Measured on this repo: one changed source selects ~7 test files, which is
// seconds. Seventeen changed sources selected 374 of 909 test files and took
// 136s, so the selection widens far faster than the change does and a plain
// source count is only a proxy for it. WIDE_CHANGE_SOURCES is where that proxy
// has been observed to leave the budget, not a principled limit.

import { spawnSync } from "node:child_process";
import process from "node:process";

import { readCoverageState } from "./coverage.mjs";

export const BUDGET_SECONDS = 60;
export const WIDE_CHANGE_SOURCES = 8;

const SOURCE = /^src\/.+\.(ts|tsx)$/;
const TEST = /\.(test|spec)\.(ts|tsx)$/;
const LCOV = "coverage/lcov.info";

/** Sources this change edits, as opposed to the tests it edits. */
export function classifyFiles(files) {
  return {
    source: files.filter((file) => SOURCE.test(file) && !TEST.test(file)),
    test: files.filter((file) => TEST.test(file)),
  };
}

/**
 * How much of the gate is worth running, given the changed files and what we
 * know about the coverage report CRAP would be scored against.
 *
 * `coverage` is `{ exists, stale }`: `stale` means the report is older than the
 * newest changed source, so its numbers describe a different tree.
 */
export function planPush({ files, coverage }) {
  const { source, test } = classifyFiles(files);

  if (files.length === 0) {
    return { mode: "nothing", crap: "not-needed", reason: "no changed files", source, test, affected: [] };
  }

  if (source.length > WIDE_CHANGE_SOURCES) {
    return {
      mode: "typecheck-only",
      crap: crapDecision(coverage),
      reason: `${source.length} changed sources (> ${WIDE_CHANGE_SOURCES}): the affected-test selection would run most of the suite, so this layer proves types only. CI runs the full suite.`,
      source,
      test,
      affected: [],
    };
  }

  if (source.length > 0) {
    return {
      mode: "affected-tests",
      crap: crapDecision(coverage),
      reason: `${source.length} changed source(s): typecheck, the tests related to them, and CRAP.`,
      source,
      test,
      // A test file edited alongside the sources is related to itself, so it has
      // to be in the selection too: otherwise a change to the assertion and a
      // change to the code under it can pass without that assertion ever running.
      affected: [...source, ...test],
    };
  }

  if (test.length > 0) {
    return {
      mode: "changed-tests",
      crap: "not-needed",
      reason: `${test.length} changed test file(s) and no sources: run those tests only.`,
      source,
      test,
      affected: test,
    };
  }

  return {
    mode: "nothing",
    crap: "not-needed",
    reason: "no changed source or test files",
    source,
    test,
    affected: [],
  };
}

function crapDecision(coverage) {
  if (!coverage.exists) return "skip-missing-coverage";
  if (coverage.stale) return "skip-stale-coverage";
  return "run";
}

function git(args) {
  const result = spawnSync("git", args, { encoding: "utf8" });
  if (result.status !== 0) return [];
  return result.stdout.split("\n").filter(Boolean);
}

function changedFiles(base) {
  // Against the working tree, not HEAD, so a local run proves what is about to
  // be pushed. In CI the tree is clean and this degenerates to the range.
  // A failing diff is reported rather than read as an empty one: an empty change
  // means "nothing to prove", so swallowing the error would turn a bad base or a
  // broken repository into a green hook.
  const diff = spawnSync("git", ["diff", "--name-only", "--diff-filter=ACMR", base], { encoding: "utf8" });
  if (diff.status !== 0) {
    console.error(`[push] git diff against ${base} failed: ${(diff.stderr ?? "").trim()}`);
    return null;
  }
  return [...new Set([...diff.stdout.split("\n"), ...git(["ls-files", "--others", "--exclude-standard"])])]
    .filter(Boolean)
    .sort();
}

function run(label, command, args, { reportOnly = false, env = process.env } = {}) {
  const started = Date.now();
  const result = spawnSync(command, args, { stdio: "inherit", env });
  const seconds = (Date.now() - started) / 1000;
  const status = result.status ?? 1;
  const verdict = status === 0 ? "ok" : reportOnly ? "reported (not blocking here)" : "FAILED";
  timings.push(`${label} ${seconds.toFixed(1)}s`);
  console.log(`[push] ${label}: ${verdict} in ${seconds.toFixed(1)}s`);
  return { status: reportOnly ? 0 : status, seconds };
}

const timings = [];

function main(argv) {
  if (process.env.PUSH_GATE_SKIP === "1") {
    console.log("[push] skipped via PUSH_GATE_SKIP=1; CI still runs every gate");
    return 0;
  }

  const base = argv.includes("--base") ? argv[argv.indexOf("--base") + 1] : "origin/main";
  // ^{commit} rejects a path or blob (`HEAD:README.md`) that rev-parse would
  // otherwise accept, and that git diff then refuses.
  if (!base || !git(["rev-parse", "--verify", "--quiet", `${base}^{commit}`]).length) {
    // An unresolvable base yields an empty diff, and an empty diff reads as
    // "nothing to prove": a typo would silently disable the hook.
    console.error(`[push] base ${base || "(empty)"} does not resolve to a commit; pass --base <ref>`);
    return 2;
  }

  const files = changedFiles(base);
  if (files === null) return 2;
  const { source } = classifyFiles(files);
  const coverage = readCoverageState({ lcovPath: LCOV, sourcePaths: source });
  const plan = planPush({ files, coverage });

  if (plan.mode === "nothing") {
    console.log(`[push] ${plan.reason} against ${base}, nothing to prove`);
    return 0;
  }
  console.log(`[push] ${plan.reason}`);

  const crapBlocking = process.env.PUSH_GATE_CRAP === "block";
  let blocked = false;

  const work = [];
  if (plan.mode === "typecheck-only" || plan.mode === "affected-tests") {
    work.push(() => run("typecheck", "npx", ["tsc", "--noEmit", "--skipLibCheck"]));
  }
  if (plan.mode === "affected-tests") {
    work.push(() =>
      run("affected tests", "npx", ["vitest", "related", "--run", "--reporter=dot", ...plan.affected]),
    );
  }
  if (plan.mode === "changed-tests") {
    work.push(() => run("changed tests", "npx", ["vitest", "--run", ...plan.test]));
  }

  if (plan.crap === "run") {
    // CRAP is a PR-time gate. At push time it is reported, because the branch may
    // carry a known-red baseline that needs a human decision (cover or split), and a
    // hook that blocks on that gets bypassed. Set PUSH_GATE_CRAP=block to enforce.
    work.push(() =>
      run("CRAP on changed", "node", ["scripts/ub-gate.mjs"], {
        reportOnly: !crapBlocking,
        // ub-gate has its own default; without this it would score a different
        // file set than the one this run planned against. UB_GATE_REQUIRE_TOOLS
        // makes a missing scorer fail instead of skip, which is what blocking
        // CRAP asked for.
        env: { ...process.env, UB_GATE_BASE: base, UB_GATE_REQUIRE_TOOLS: crapBlocking ? "1" : "0" },
      }),
    );
  } else if (plan.crap.startsWith("skip-")) {
    const why =
      plan.crap === "skip-missing-coverage"
        ? `there is no usable ${LCOV}`
        : `${LCOV} is older than a changed source, so its numbers describe the tree before that edit`;
    if (crapBlocking) {
      // Asking for a blocking CRAP and then skipping it would report success for
      // a gate that never ran.
      console.error(`[push] CRAP is blocking but cannot be scored: ${why}. Run \`npm run test:coverage\`.`);
      blocked = true;
    } else {
      // Producing a report here means running the whole suite: 4 minutes, and the
      // hook becomes the thing people bypass.
      console.log(`[push] CRAP skipped: ${why}. Run \`npm run test:coverage\`; CI runs the gate anyway.`);
    }
  }

  const started = Date.now();
  for (const step of work) {
    const { status } = step();
    if (status !== 0) {
      console.error("[push] blocking failure; fix it, or PUSH_GATE_SKIP=1 with a reason");
      return 1;
    }
  }

  const total = (Date.now() - started) / 1000;
  const verdict = total > BUDGET_SECONDS ? "over budget" : "within budget";
  console.log(`[push] ${work.length} steps in ${total.toFixed(1)}s (${verdict}: ${BUDGET_SECONDS}s): ${timings.join(", ")}`);
  return blocked ? 1 : 0;
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = main(process.argv.slice(2));
}
