// Run explicitly: node docker/checks/sandbox-mounts.live.mjs
// Uses real, short-lived Docker containers. No LLM or live user data.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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

test("real sandboxes enforce shared read-only and private read-write mounts across recreation", () => {
  const root = mkdtempSync(join(tmpdir(), "openhands-sandbox-check-"));
  chmodSync(root, 0o755);
  const users = ["alice", "bob"].map((subject) =>
    tenantDirectoryId("http://localhost:8002", subject),
  );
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
      const { Mounts, Tmpfs, CapDrop, SecurityOpt } = config.HostConfig;
      const dockerArgs = [
        "run",
        "--rm",
        "--network",
        "none",
        "--user",
        config.User,
        "--workdir",
        config.WorkingDir,
        "--entrypoint",
        "node",
      ];
      for (const cap of CapDrop) dockerArgs.push("--cap-drop", cap);
      for (const option of SecurityOpt)
        dockerArgs.push("--security-opt", option);
      for (const [path, options] of Object.entries(Tmpfs))
        dockerArgs.push("--tmpfs", `${path}:${options}`);
      for (const mount of Mounts) {
        dockerArgs.push(
          "--mount",
          `type=bind,src=${mount.Source},dst=${mount.Target}${mount.ReadOnly ? ",readonly" : ""}`,
        );
      }
      dockerArgs.push("node:24.22.1-slim", "-e");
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
      execFileSync("docker", [...dockerArgs, check], { stdio: "pipe" });
      execFileSync(
        "docker",
        [
          ...dockerArgs,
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
    rmSync(root, { recursive: true, force: true });
  }
});
