import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { deploymentDirectory } from "../../scripts/deployment-paths.mjs";

test("moving deployment state out of scratch preserves credentials and never overwrites a newer setup", () => {
  const project = mkdtempSync(join(tmpdir(), "openhands-deployment-paths-"));
  try {
    const legacy = join(project, ".tmp", "openhands-deployment");
    mkdirSync(legacy, { recursive: true });
    writeFileSync(join(legacy, "credential"), "original");
    const directory = deploymentDirectory(project);
    assert.equal(
      readFileSync(join(directory, "credential"), "utf8"),
      "original",
    );
    assert.equal(existsSync(legacy), false);
    mkdirSync(legacy);
    writeFileSync(join(legacy, "credential"), "older scratch copy");
    assert.equal(deploymentDirectory(project), directory);
    assert.equal(
      readFileSync(join(directory, "credential"), "utf8"),
      "original",
    );
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});
