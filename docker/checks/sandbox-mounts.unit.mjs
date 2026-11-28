import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  createSandboxContainerConfig,
  SANDBOX_ROOT_CAPABILITIES,
  tenantDirectoryId,
} from "../sandbox-mounts.mjs";

test("tenant directories distinguish both identity provider and subject", () => {
  const alice = tenantDirectoryId("http://localhost:8002", "alice");
  assert.equal(alice, tenantDirectoryId("http://localhost:8002", "alice"));
  assert.notEqual(alice, tenantDirectoryId("http://localhost:8002", "bob"));
  assert.notEqual(alice, tenantDirectoryId("https://other.example", "alice"));
  assert.match(alice, /^[a-f0-9]{64}$/);
  assert.throws(() => tenantDirectoryId("http://localhost:8002", ""));
});

test("untrusted paths cannot select another tenant's bind source", () => {
  const root = mkdtempSync(join(tmpdir(), "openhands-mount-policy-"));
  try {
    const tenant = tenantDirectoryId("http://localhost:8002", "alice");
    const directory = join(root, "users", tenant);
    mkdirSync(directory, { recursive: true });
    mkdirSync(join(root, "other"));
    symlinkSync(join(root, "other"), join(directory, "workspace"));
    assert.throws(() =>
      createSandboxContainerConfig({ root, tenantId: "../other" }),
    );
    assert.throws(() =>
      createSandboxContainerConfig({ root, tenantId: tenant }),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function sandboxConfig(root, tenantId, rootAccess) {
  return createSandboxContainerConfig({ root, tenantId, rootAccess });
}

test("sandboxes run unprivileged and cannot elevate by default", () => {
  const root = mkdtempSync(join(tmpdir(), "openhands-mount-policy-"));
  try {
    const tenantId = tenantDirectoryId("http://localhost:8002", "alice");
    const directory = join(root, "users", tenantId);
    mkdirSync(join(directory, "workspace"), { recursive: true });

    const config = sandboxConfig(root, tenantId, false);

    assert.equal(config.User, "10001:10001");
    assert.deepEqual(config.HostConfig.CapDrop, ["ALL"]);
    assert.deepEqual(config.HostConfig.CapAdd, []);
    assert.deepEqual(config.HostConfig.SecurityOpt, [
      "no-new-privileges:true",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("root access grants package-management capabilities but never SYS_ADMIN", () => {
  const root = mkdtempSync(join(tmpdir(), "openhands-mount-policy-"));
  try {
    const tenantId = tenantDirectoryId("http://localhost:8002", "alice");
    const directory = join(root, "users", tenantId);
    mkdirSync(join(directory, "workspace"), { recursive: true });

    const config = sandboxConfig(root, tenantId, true);

    assert.equal(config.User, "0:0");
    // No-new-privileges would block sudo, so it is dropped in this mode.
    assert.deepEqual(config.HostConfig.SecurityOpt, []);
    assert.deepEqual(config.HostConfig.CapAdd, SANDBOX_ROOT_CAPABILITIES);
    // Everything else stays dropped: without SYS_ADMIN the tenant mask still
    // cannot be unmounted, so other tenants' directories stay unreachable.
    assert.deepEqual(config.HostConfig.CapDrop, ["ALL"]);
    assert.ok(!config.HostConfig.CapAdd.includes("SYS_ADMIN"));
    assert.match(
      config.HostConfig.Tmpfs["/opt/openhands/users"],
      /mode=0700/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
