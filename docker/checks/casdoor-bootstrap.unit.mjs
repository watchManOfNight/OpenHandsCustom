import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { prepareCasdoor } from "../../scripts/prepare-casdoor.mjs";
import { seedCasdoorUsers } from "../../scripts/seed-casdoor-local-users.mjs";
const env = {
  CASDOOR_ADMIN_PASSWORD: "example-admin-password",
  OPENHANDS_PASSWORD: "example-user-password",
};

test("repeated setup preserves the OIDC client and administrative credentials", () => {
  const directory = mkdtempSync(join(tmpdir(), "openhands-casdoor-"));
  try {
    const missing = join(directory, "missing-passwords");
    assert.throws(
      () => prepareCasdoor(missing, { env: {} }),
      /CASDOOR_ADMIN_PASSWORD/,
    );
    assert.equal(existsSync(missing), false);
    prepareCasdoor(directory, { env });
    seedCasdoorUsers(directory, env);
    const original = readFileSync(join(directory, "client.json"), "utf8");
    const firstUser = JSON.parse(
      readFileSync(join(directory, "init_data.json"), "utf8"),
    ).users[0];
    const updatedEnv = { ...env, OPENHANDS_PASSWORD: "updated-user-password" };
    prepareCasdoor(directory, { env: updatedEnv });
    seedCasdoorUsers(directory, updatedEnv);
    assert.equal(
      readFileSync(join(directory, "client.json"), "utf8"),
      original,
    );
    const updatedUser = JSON.parse(
      readFileSync(join(directory, "init_data.json"), "utf8"),
    ).users[0];
    assert.equal(updatedUser.id, firstUser.id);
    assert.equal(updatedUser.password, updatedEnv.OPENHANDS_PASSWORD);
    assert.equal(existsSync(join(directory, "admin-password.txt")), false);
    assert.equal(statSync(join(directory, "client.json")).mode & 0o777, 0o600);
    assert.throws(() =>
      prepareCasdoor(directory, { origin: "http://localhost:9002", env }),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
