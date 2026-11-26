// Disposable Casdoor instance: never rotates accounts in the running deployment.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareCasdoor } from "../../scripts/prepare-casdoor.mjs";
import { seedCasdoorUsers } from "../../scripts/seed-casdoor-local-users.mjs";
import { syncCasdoorPasswords } from "../../scripts/sync-casdoor-passwords.mjs";
import { OPENHANDS_ACCOUNT } from "../../scripts/deployment-accounts.mjs";

const root = mkdtempSync(join(tmpdir(), "openhands-password-live-"));
const bootstrap = join(root, "bootstrap"),
  data = join(root, "data");
mkdirSync(data);
const name = `oh-password-check-${randomBytes(6).toString("hex")}`;
const origin = "http://localhost:19002";
const env = {
  CASDOOR_ADMIN_PASSWORD: randomBytes(24).toString("base64url"),
  OPENHANDS_PASSWORD: randomBytes(24).toString("base64url"),
};
const defaults = JSON.parse(
  readFileSync(new URL("../../config/defaults.json", import.meta.url), "utf8"),
);
const docker = (...args) =>
  execFileSync("docker", args, {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
  });
let started = false;
let stage = "bootstrap";
try {
  prepareCasdoor(bootstrap, {
    env,
    origin,
    callback: "http://localhost:19000/auth/callback",
  });
  seedCasdoorUsers(bootstrap, env);
  const runtimeEnv = join(root, "runtime.env");
  writeFileSync(
    runtimeEnv,
    readFileSync(join(bootstrap, "casdoor.env"), "utf8") +
      `initAdminPassword=${env.CASDOOR_ADMIN_PASSWORD}\n`,
    { mode: 0o600 },
  );
  docker(
    "run",
    "-d",
    "--name",
    name,
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges:true",
    "-p",
    "127.0.0.1:19002:8000",
    "--env-file",
    runtimeEnv,
    "--mount",
    `type=bind,src=${bootstrap},dst=/bootstrap,readonly`,
    "--mount",
    `type=bind,src=${data},dst=/data`,
    `${defaults.images.casdoor}:v${defaults.versions.casdoor}`,
  );
  started = true;
  stage = "startup";
  let healthy = false;
  for (let i = 0; i < 60; i++) {
    try {
      healthy = (
        await fetch(`${origin}/api/health`, {
          signal: AbortSignal.timeout(1000),
        })
      ).ok;
    } catch {}
    if (healthy) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  assert.ok(healthy);
  stage = "initial environment login";
  assert.equal(await syncCasdoorPasswords(bootstrap, env), false);
  const login = async (account, password) => {
    const response = await fetch(`${origin}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: origin },
      body: JSON.stringify({
        username: account,
        password,
        organization: account === "admin" ? "built-in" : "openhands",
        application: account === "admin" ? "app-built-in" : "app-openhands",
        type: "login",
        signinMethod: "Password",
      }),
    });
    return {
      ok: (await response.json()).status === "ok",
      cookie: response.headers
        .getSetCookie()
        .map((value) => value.split(";", 1)[0])
        .join("; "),
    };
  };
  const getId = async (password) => {
    const admin = await login("admin", password);
    assert.ok(admin.ok);
    const response = await fetch(
      `${origin}/api/get-user?id=${encodeURIComponent(`openhands/${OPENHANDS_ACCOUNT.username}`)}`,
      { headers: { Cookie: admin.cookie, Origin: origin } },
    );
    const body = await response.json();
    assert.equal(body.status, "ok");
    return body.data.id;
  };
  const before = await getId(env.CASDOOR_ADMIN_PASSWORD);
  stage = "existing-account password rotation";
  const updated = {
    CASDOOR_ADMIN_PASSWORD: randomBytes(24).toString("base64url"),
    OPENHANDS_PASSWORD: randomBytes(24).toString("base64url"),
  };
  assert.equal(await syncCasdoorPasswords(bootstrap, updated), true);
  assert.equal(
    (await login(OPENHANDS_ACCOUNT.username, updated.OPENHANDS_PASSWORD)).ok,
    true,
  );
  assert.equal(
    (await login(OPENHANDS_ACCOUNT.username, env.OPENHANDS_PASSWORD)).ok,
    false,
  );
  assert.equal(await getId(updated.CASDOOR_ADMIN_PASSWORD), before);
  stage = "repeat deployment";
  assert.equal(await syncCasdoorPasswords(bootstrap, updated), false);
  console.log(
    "Real Casdoor verified: environment passwords, existing-account rotation, unchanged user ID, old-password rejection and idempotent redeployment.",
  );
} catch (error) {
  console.error(
    `Disposable password verification failed at ${stage} (${error.name}); credentials were not logged.`,
  );
  process.exitCode = 1;
} finally {
  if (started) {
    docker("stop", name);
    docker("rm", name);
  }
  rmSync(root, { recursive: true, force: true });
}
