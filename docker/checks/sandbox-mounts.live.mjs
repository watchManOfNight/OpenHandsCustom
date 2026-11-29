// Run explicitly: node docker/checks/sandbox-mounts.live.mjs
// Uses real, short-lived Docker containers. No LLM or live user data.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  createSandboxContainerConfig,
  tenantDirectoryId,
} from "../sandbox-mounts.mjs";

// A named volume must not be encoded as a bind mount: encoding the fixed volume
// name as a host path would silently mount nothing shared and could even create
// a spurious host directory.
function mountArg(mount, source = mount.Source) {
  const readonly = mount.ReadOnly ? ",readonly" : "";
  const type = mount.Type === "volume" ? "volume" : "bind";
  return `type=${type},src=${source},dst=${mount.Target}${readonly}`;
}

// The sandbox policy pins the production volume name, so the checks substitute
// a unique throwaway volume (`artifactVolume`) instead of ever touching it.
function dockerRunArgs(config, name, artifactVolume) {
  const { Mounts, Tmpfs, CapDrop, SecurityOpt } = config.HostConfig;
  const args = [
    "run",
    "--rm",
    "--name",
    name,
    "--network",
    "none",
    "--user",
    config.User,
    "--workdir",
    config.WorkingDir,
    "--entrypoint",
    "node",
  ];
  for (const cap of CapDrop) args.push("--cap-drop", cap);
  for (const option of SecurityOpt) args.push("--security-opt", option);
  for (const [path, options] of Object.entries(Tmpfs))
    args.push("--tmpfs", `${path}:${options}`);
  for (const mount of Mounts) {
    const source =
      mount.Type === "volume" ? artifactVolume : mount.Source;
    args.push("--mount", mountArg(mount, source));
  }
  return args;
}

// Creates a short-lived local-driver volume over a temporary host directory,
// shaped like the production external volume. The unique name guarantees the
// production `openhands-ci-artifacts` volume is never created or touched here.
function createArtifactVolume(hostDir) {
  const name = `openhands-ci-artifacts-check-${process.pid}-${randomBytes(4).toString("hex")}`;
  execFileSync(
    "docker",
    [
      "volume",
      "create",
      "--driver",
      "local",
      "--opt",
      "type=none",
      "--opt",
      `device=${hostDir}`,
      "--opt",
      "o=bind,rw,nosuid,nodev,noexec",
      name,
    ],
    { stdio: "pipe" },
  );
  return name;
}

function removeContainer(name) {
  try {
    execFileSync("docker", ["rm", "-f", name], { stdio: "ignore" });
  } catch {
    // `--rm` already removed it, or it never started.
  }
}

// Sandboxes run as uid 10001, so files they create inside the throwaway host
// directory are owned by that uid and cannot be removed by the host user from a
// sticky 1777 directory. A short-lived root container empties the directory
// first; only then does the host remove the (now empty) directory itself.
function cleanupArtifactHost(hostDir) {
  try {
    execFileSync(
      "docker",
      [
        "run",
        "--rm",
        "--network",
        "none",
        "--user",
        "0:0",
        "-v",
        `${hostDir}:/cleanup`,
        "node:24.22.1-slim",
        "-e",
        "const fs=require('node:fs');for(const e of fs.readdirSync('/cleanup'))fs.rmSync('/cleanup/'+e,{recursive:true,force:true})",
      ],
      { stdio: "ignore" },
    );
  } catch {
    // Best effort: fall through to local removal.
  }
  rmSync(hostDir, { recursive: true, force: true });
}

test("real sandboxes enforce shared read-only and private read-write mounts across recreation", () => {
  const root = mkdtempSync(join(tmpdir(), "openhands-sandbox-check-"));
  chmodSync(root, 0o755);
  const artifactHost = mkdtempSync(join(tmpdir(), "openhands-artifacts-check-"));
  chmodSync(artifactHost, 0o1777);
  const artifactVolume = createArtifactVolume(artifactHost);
  const users = ["alice", "bob"].map((subject) =>
    tenantDirectoryId("http://localhost:8002", subject),
  );
  const containerNames = [];
  try {
    writeFileSync(join(root, "shared.txt"), "shared-reference");
    for (const user of users) {
      const workspace = join(root, "users", user, "workspace");
      mkdirSync(workspace, { recursive: true });
      // Only disposable fixtures are made writable by the test container uid.
      chmodSync(workspace, 0o777);
      writeFileSync(join(workspace, "private.txt"), user);
    }
    for (const user of users) {
      const config = createSandboxContainerConfig({ root, tenantId: user });
      const name = `openhands-sandbox-check-${user.slice(0, 12)}`;
      containerNames.push(name);
      const dockerArgs = dockerRunArgs(config, name, artifactVolume);
      const check = `
        const assert = require('node:assert/strict');
        const fs = require('node:fs');
        assert.notEqual(process.getuid(), 0);
        assert.equal(fs.readFileSync('/opt/openhands/shared.txt', 'utf8'), 'shared-reference');
        assert.throws(() => fs.writeFileSync('/opt/openhands/shared.txt', 'changed'), {code:'EROFS'});
        assert.throws(() => fs.readdirSync('/opt/openhands/users'), {code:'EACCES'});
        for (const id of ${JSON.stringify(users)}) {
          assert.throws(() => fs.readFileSync('/opt/openhands/users/' + id + '/workspace/private.txt'), {code:'EACCES'});
        }
        assert.equal(fs.readFileSync('private.txt','utf8'), ${JSON.stringify(user)});
        fs.writeFileSync('created.txt', 'survives-recreation');
        assert.equal(fs.existsSync('/var/run/docker.sock'), false);
      `;
      execFileSync("docker", [...dockerArgs, "node:24.22.1-slim", "-e", check], {
        stdio: "pipe",
      });
      execFileSync(
        "docker",
        [
          ...dockerArgs,
          "node:24.22.1-slim",
          "-e",
          "require('node:assert/strict').equal(require('node:fs').readFileSync('created.txt','utf8'),'survives-recreation')",
        ],
        { stdio: "pipe" },
      );
      assert.equal(
        readFileSync(
          join(root, "users", user, "workspace", "created.txt"),
          "utf8",
        ),
        "survives-recreation",
      );
    }
  } finally {
    for (const name of containerNames) removeContainer(name);
    try {
      execFileSync("docker", ["volume", "rm", artifactVolume], {
        stdio: "ignore",
      });
    } catch {
      // A container may still be attached if it could not be removed.
    }
    cleanupArtifactHost(artifactHost);
    rmSync(root, { recursive: true, force: true });
  }
});

test("shared artifact volume is writable across tenants without leaking private workspaces", () => {
  const root = mkdtempSync(join(tmpdir(), "openhands-sandbox-check-"));
  chmodSync(root, 0o755);
  const artifactHost = mkdtempSync(join(tmpdir(), "openhands-artifacts-check-"));
  chmodSync(artifactHost, 0o1777);
  const artifactVolume = createArtifactVolume(artifactHost);
  const [alice, bob] = ["alice", "bob"].map((subject) =>
    tenantDirectoryId("http://localhost:8002", subject),
  );
  const containerNames = [];
  try {
    writeFileSync(join(root, "shared.txt"), "shared-reference");
    for (const id of [alice, bob]) {
      const workspace = join(root, "users", id, "workspace");
      mkdirSync(workspace, { recursive: true });
      chmodSync(workspace, 0o777);
    }
    const configs = {
      alice: createSandboxContainerConfig({ root, tenantId: alice }),
      bob: createSandboxContainerConfig({ root, tenantId: bob }),
    };
    const run = (tenant, script) => {
      const name = `${artifactVolume}-${tenant}`;
      containerNames.push(name);
      execFileSync(
        "docker",
        [
          ...dockerRunArgs(configs[tenant], name, artifactVolume),
          "node:24.22.1-slim",
          "-e",
          script,
        ],
        { stdio: "pipe" },
      );
    };

    // A publishes into the shared volume and keeps a private workspace file.
    run(
      "alice",
      `
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      assert.notEqual(process.getuid(), 0);
      fs.mkdirSync('/mnt/ci-artifacts/ci/main/run1', { recursive: true });
      fs.writeFileSync('/mnt/ci-artifacts/ci/main/run1/result.txt', 'alice-v1');
      fs.mkdirSync('/mnt/ci-artifacts/rewrite', { recursive: true });
      fs.writeFileSync('/mnt/ci-artifacts/rewrite/old.txt', 'old');
      fs.writeFileSync('alice-private.txt', 'alice-secret');
      assert.throws(() => fs.writeFileSync('/opt/openhands/shared.txt', 'changed'), { code: 'EROFS' });
      assert.throws(() => fs.readdirSync('/opt/openhands/users'), { code: 'EACCES' });
      const lines = fs.readFileSync('/proc/self/mountinfo', 'utf8').split(String.fromCharCode(10));
      const line = lines.find((l) => l.indexOf(' /mnt/ci-artifacts ') !== -1);
      assert.ok(line, 'shared artifact volume must be mounted');
      assert.ok(line.split(' ')[5].indexOf('rw') !== -1, 'shared artifact volume must be writable');
      `,
    );

    // B reads A's artifact, rewrites it, copies it into B's private workspace,
    // and re-publishes one key from scratch (delete then rewrite).
    run(
      "bob",
      `
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      assert.notEqual(process.getuid(), 0);
      assert.equal(fs.readFileSync('/mnt/ci-artifacts/ci/main/run1/result.txt', 'utf8'), 'alice-v1');
      fs.writeFileSync('/mnt/ci-artifacts/ci/main/run1/result.txt', 'bob-v2');
      fs.copyFileSync('/mnt/ci-artifacts/ci/main/run1/result.txt', 'copied-result.txt');
      fs.rmSync('/mnt/ci-artifacts/rewrite', { recursive: true, force: true });
      fs.mkdirSync('/mnt/ci-artifacts/rewrite', { recursive: true });
      fs.writeFileSync('/mnt/ci-artifacts/rewrite/new.txt', 'new');
      assert.deepEqual(fs.readdirSync('/mnt/ci-artifacts/rewrite').sort(), ['new.txt']);
      assert.throws(() => fs.writeFileSync('/opt/openhands/shared.txt', 'changed'), { code: 'EROFS' });
      assert.throws(() => fs.readdirSync('/opt/openhands/users'), { code: 'EACCES' });
      `,
    );

    // A reads B's rewrite and must not see B's private workspace copy.
    run(
      "alice",
      `
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      assert.notEqual(process.getuid(), 0);
      assert.equal(fs.readFileSync('/mnt/ci-artifacts/ci/main/run1/result.txt', 'utf8'), 'bob-v2');
      assert.deepEqual(fs.readdirSync('/mnt/ci-artifacts/rewrite').sort(), ['new.txt']);
      assert.equal(fs.readFileSync('/mnt/ci-artifacts/rewrite/new.txt', 'utf8'), 'new');
      assert.throws(() => fs.readFileSync('/opt/openhands/users/${bob}/workspace/copied-result.txt'), { code: 'EACCES' });
      assert.throws(() => fs.readFileSync('/opt/openhands/users/${alice}/workspace/alice-private.txt'), { code: 'EACCES' });
      `,
    );
  } finally {
    for (const name of containerNames) removeContainer(name);
    try {
      execFileSync("docker", ["volume", "rm", artifactVolume], {
        stdio: "ignore",
      });
    } catch {
      // A container may still be attached if it could not be removed.
    }
    cleanupArtifactHost(artifactHost);
    rmSync(root, { recursive: true, force: true });
  }
});
