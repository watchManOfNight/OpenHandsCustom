import assert from "node:assert/strict";
import { mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { readCoverageState } from "./coverage.mjs";

function workspace() {
  const dir = mkdtempSync(path.join(tmpdir(), "coverage-state-"));
  const lcovPath = path.join(dir, "lcov.info");
  const sourcePath = path.join(dir, "use-terminal.ts");
  writeFileSync(lcovPath, "TN:\n");
  writeFileSync(sourcePath, "export {};\n");
  return { lcovPath, sourcePath };
}

test("a report older than an edited source is stale, and a newer one is not", () => {
  const { lcovPath, sourcePath } = workspace();

  utimesSync(sourcePath, new Date(1_000), new Date(1_000));
  utimesSync(lcovPath, new Date(2_000), new Date(2_000));
  assert.equal(readCoverageState({ lcovPath, sourcePaths: [sourcePath] }).stale, false);

  utimesSync(sourcePath, new Date(3_000), new Date(3_000));
  assert.equal(readCoverageState({ lcovPath, sourcePaths: [sourcePath] }).stale, true);
});

test("a missing report is reported missing, not stale", () => {
  const { lcovPath } = workspace();

  const state = readCoverageState({ lcovPath: `${lcovPath}.absent`, sourcePaths: [] });

  assert.equal(state.exists, false);
  assert.equal(state.stale, false);
});

test("an empty report is reported missing, because nothing can be scored from it", () => {
  const { lcovPath } = workspace();
  writeFileSync(lcovPath, "");

  const state = readCoverageState({ lcovPath, sourcePaths: [] });

  assert.equal(state.exists, false);
});

test("the report carries its own age, so a score can be dated", () => {
  const { lcovPath, sourcePath } = workspace();
  utimesSync(lcovPath, new Date(1_000), new Date(1_000));

  const state = readCoverageState({
    lcovPath,
    sourcePaths: [sourcePath],
    now: 1_000 + 7_200_000,
  });

  assert.equal(state.ageSeconds, 7_200);
});
