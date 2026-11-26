// Real local deployment check; credentials stay in ignored bootstrap files.
import { chromium } from "playwright";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { DEFAULT_WORKING_DIR } from "../../src/api/agent-server-config.ts";
import { deploymentDirectory } from "../../scripts/deployment-paths.mjs";
import {
  deploymentAccounts,
  loadDeploymentEnvironment,
} from "../../scripts/deployment-accounts.mjs";
const workspace = resolve("/", DEFAULT_WORKING_DIR);

const stateDirectory = deploymentDirectory(resolve("."));
loadDeploymentEnvironment(resolve("."));
const accounts = deploymentAccounts();
if (!accounts.test)
  throw new Error(
    "Set OPENHANDS_TEST_PASSWORD before running the two-user browser verification",
  );
const evidence = resolve(stateDirectory, "evidence");
mkdirSync(evidence, { recursive: true, mode: 0o700 });
const browser = await chromium.connectOverCDP("http://127.0.0.1:19222");
const contexts = [];
const ledger = [];
let stage = "login form";
async function login(name) {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  contexts.push(context);
  const page = await context.newPage();
  await page.goto("http://localhost:8000/canvas/", {
    waitUntil: "domcontentloaded",
  });
  await page.waitForSelector("input", { timeout: 45000 });
  assert.equal(new URL(page.url()).origin, "http://localhost:8002");
  const account = Object.values(accounts).find(
    (account) => account.username === name,
  );
  await page.locator("#username").fill(account.username);
  await page.locator('input[type="password"]').fill(account.password);
  await page
    .getByRole("button", { name: /^(登录|登 录|Sign in|Sign In|Login)$/i })
    .click();
  await page.waitForURL(
    (url) =>
      url.hostname.startsWith("u-") && url.pathname.startsWith("/canvas"),
    { timeout: 150000, waitUntil: "domcontentloaded" },
  );
  await page.waitForTimeout(1500);
  const consent = page.getByRole("button", {
    name: /Confirm preferences|确认偏好/,
  });
  if (await consent.isVisible()) {
    await page.getByRole("checkbox").first().uncheck();
    await consent.click();
  }
  const skip = page.getByText(/^(Skip for now|暂时跳过)$/);
  if (await skip.isVisible()) await skip.click();
  await page.screenshot({ path: `${evidence}/canvas-${name}.png` });
  return page;
}
async function api(page, path, { method = "GET", body } = {}) {
  return page.evaluate(
    async ({ path, method, body }) => {
      const response = await fetch(path, {
        method,
        headers: body ? { "Content-Type": "application/json" } : {},
        body: body ? JSON.stringify(body) : undefined,
        redirect: "manual",
      });
      const text = await response.text();
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
      return { status: response.status, data };
    },
    { path, method, body },
  );
}
function docker(...args) {
  return execFileSync("docker", args, {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
  });
}
function sandboxName(page) {
  return `oh-sandbox-${new URL(page.url()).hostname.slice(2).split(".")[0]}`;
}
async function socketCheck(page, id) {
  return page.evaluate(
    (conversationId) =>
      new Promise((resolve) => {
        const socket = new WebSocket(
          `${location.origin.replace(/^http/, "ws")}/sockets/events/${conversationId}`,
        );
        const timeout = setTimeout(() => {
          socket.close();
          resolve({ received: false, timeout: true });
        }, 8000);
        socket.onmessage = (event) => {
          const message = JSON.parse(event.data);
          if (message.key === "full_state") {
            clearTimeout(timeout);
            socket.close();
            resolve({ received: true });
          }
        };
        socket.onclose = (event) => {
          clearTimeout(timeout);
          resolve({ received: false, code: event.code });
        };
      }),
    id,
  );
}
try {
  if (process.argv.includes("--inspect")) {
    const context = await browser.newContext();
    contexts.push(context);
    const page = await context.newPage();
    await page.goto("http://localhost:8000/canvas/", {
      waitUntil: "domcontentloaded",
    });
    await page.waitForSelector("input");
    await page.screenshot({ path: `${evidence}/casdoor-login.png` });
    console.log(
      JSON.stringify(
        await page.locator("input").evaluateAll((elements) =>
          elements.map((input) => ({
            type: input.type,
            id: input.id,
            placeholder: input.placeholder,
          })),
        ),
      ),
    );
    console.log(
      JSON.stringify(await page.getByRole("button").allTextContents()),
    );
  } else {
    let alice = await login(accounts.user.username);
    assert.equal((await api(alice, "/server_info")).status, 200);
    ledger.push("ordinary account: real OIDC login and Agent Server");
    stage = "second user login";
    const bob = await login("isolation-check");
    assert.equal((await api(bob, "/server_info")).status, 200);
    assert.notEqual(new URL(alice.url()).origin, new URL(bob.url()).origin);
    ledger.push("isolation-check: separate browser origin and Agent Server");
    stage = "private conversation";
    const id = randomUUID();
    const created = await api(alice, "/api/conversations", {
      method: "POST",
      body: {
        conversation_id: id,
        title: "Deployment isolation verification",
        autotitle: false,
        workspace: { working_dir: workspace },
        agent: {
          kind: "Agent",
          llm: {
            model: "openai/deployment-check",
            api_key: "not-a-real-key",
            base_url: "http://127.0.0.1:9",
          },
          tools: [],
        },
      },
    });
    assert.ok([200, 201].includes(created.status));
    assert.equal((await api(alice, `/api/conversations/${id}`)).status, 200);
    assert.equal((await api(bob, `/api/conversations/${id}`)).status, 404);
    ledger.push("conversation IDs cannot cross users; no model was invoked");
    stage = "WebSocket conversation ownership";
    assert.equal((await socketCheck(alice, id)).received, true);
    const foreignSocket = await socketCheck(bob, id);
    assert.equal(foreignSocket.received, false);
    assert.equal(foreignSocket.code, 4004);
    ledger.push(
      "WebSocket delivers own state and rejects another user's conversation",
    );
    stage = "cross-user request origin";
    const denied = await bob.evaluate(
      async (url) => {
        try {
          await fetch(url, { credentials: "include" });
          return false;
        } catch {
          return true;
        }
      },
      `${new URL(alice.url()).origin}/server_info`,
    );
    assert.equal(denied, true);
    ledger.push("cross-origin user request denied");
    stage = "sandbox files and mounts";
    const filename = `deployment-check-${randomUUID()}.txt`;
    docker(
      "exec",
      sandboxName(alice),
      "python",
      "-c",
      "from pathlib import Path; import sys; Path(sys.argv[1],sys.argv[2]).write_text('persistent-private-check')",
      workspace,
      filename,
    );
    const read = await api(
      alice,
      `/api/file/download?path=${encodeURIComponent(`${workspace}/${filename}`)}`,
    );
    assert.equal(read.status, 200);
    assert.equal(read.data, "persistent-private-check");
    assert.notEqual(
      (
        await api(
          bob,
          `/api/file/download?path=${encodeURIComponent(`${workspace}/${filename}`)}`,
        )
      ).status,
      200,
    );
    const inspectA = JSON.parse(docker("inspect", sandboxName(alice)))[0];
    const inspectB = JSON.parse(docker("inspect", sandboxName(bob)))[0];
    assert.equal(inspectA.Config.User, "10001:10001");
    assert.equal(inspectA.HostConfig.Privileged, false);
    assert.equal(
      inspectA.Mounts.some(
        (mount) => mount.Destination === "/var/run/docker.sock",
      ),
      false,
    );
    assert.equal(
      inspectA.Mounts.find((mount) => mount.Destination === "/opt/openhands")
        .RW,
      false,
    );
    assert.equal(
      Object.keys(inspectA.NetworkSettings.Networks).some(
        (name) => name in inspectB.NetworkSettings.Networks,
      ),
      false,
    );
    const publicFile = `deployment-public-${randomUUID()}.txt`;
    docker(
      "exec",
      "openhands-control-plane",
      "node",
      "-e",
      "require('node:fs').writeFileSync('/opt/openhands/'+process.argv[1],'shared-reference',{flag:'wx',mode:0o644})",
      publicFile,
    );
    try {
      docker(
        "exec",
        sandboxName(alice),
        "python",
        "-c",
        [
          "from pathlib import Path",
          "import os,sys,errno",
          "file=Path('/opt/openhands')/sys.argv[1]",
          "assert file.read_text() == 'shared-reference'",
          "try:",
          " file.write_text('changed')",
          " raise AssertionError('Shared directory was writable')",
          "except OSError as error:",
          " assert error.errno == errno.EROFS",
          "try:",
          " os.listdir('/opt/openhands/users')",
          " raise AssertionError('Private users were visible')",
          "except PermissionError:",
          " pass",
        ].join("\n"),
        publicFile,
      );
    } finally {
      docker(
        "exec",
        "openhands-control-plane",
        "node",
        "-e",
        "require('node:fs').unlinkSync('/opt/openhands/'+process.argv[1])",
        publicFile,
      );
    }
    const tenantId = inspectA.Config.Labels["dev.openhands.local-tenant"];
    assert.notEqual(
      (
        await api(
          bob,
          `/api/file/download?path=${encodeURIComponent(`/opt/openhands/users/${tenantId}/workspace/${filename}`)}`,
        )
      ).status,
      200,
    );
    ledger.push(
      "private files, read-only shared root, non-root sandbox and isolated networks",
    );
    stage = "container recreation";
    docker("stop", sandboxName(alice));
    docker("rm", sandboxName(alice));
    assert.equal((await api(alice, `/api/conversations/${id}`)).status, 200);
    assert.equal(
      (
        await api(
          alice,
          `/api/file/download?path=${encodeURIComponent(`${workspace}/${filename}`)}`,
        )
      ).data,
      "persistent-private-check",
    );
    ledger.push("conversation and workspace survive sandbox recreation");
    stage = "Casdoor and shared backend restart";
    const previousOrigin = new URL(alice.url()).origin;
    docker("restart", "openhands-casdoor");
    for (let i = 0; i < 30; i++) {
      try {
        if ((await fetch("http://localhost:8002/api/health")).ok) break;
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    docker("restart", "openhands-control-plane");
    for (let i = 0; i < 30; i++) {
      try {
        if ((await fetch("http://localhost:8000/health")).ok) break;
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    alice = await login(accounts.user.username);
    assert.equal(new URL(alice.url()).origin, previousOrigin);
    assert.equal((await api(alice, `/api/conversations/${id}`)).status, 200);
    assert.equal(
      (
        await api(
          alice,
          `/api/file/download?path=${encodeURIComponent(`${workspace}/${filename}`)}`,
        )
      ).data,
      "persistent-private-check",
    );
    ledger.push(
      "Casdoor and shared backend restart preserve tenant identity and data",
    );
    stage = "cleanup and logout";
    await api(alice, `/api/conversations/${id}`, { method: "DELETE" });
    docker(
      "exec",
      sandboxName(alice),
      "python",
      "-c",
      "from pathlib import Path; import sys; Path(sys.argv[1],sys.argv[2]).unlink()",
      workspace,
      filename,
    );
    await api(alice, "/auth/logout", { method: "POST" });
    assert.equal((await api(alice, "/server_info")).status, 401);
    ledger.push("logout revokes access");
    stage = "Windows localhost connectivity";
    for (const url of [
      "http://localhost:8000/canvas/",
      `${new URL(alice.url()).origin}/canvas/`,
    ]) {
      const status = execFileSync(
        "/mnt/c/Windows/System32/curl.exe",
        ["-sS", "--max-time", "10", "-o", "NUL", "-w", "%{http_code}", url],
        { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
      );
      assert.equal(status.trim(), "303");
    }
    ledger.push("Windows resolves and reaches both login and tenant origins");
    console.log(
      `Deployment browser verification passed: ${ledger.length} checks. No LLM request was sent.`,
    );
  }
  writeFileSync(
    `${evidence}/result.json`,
    JSON.stringify(
      { result: "pass", checks: ledger, timestamp: new Date().toISOString() },
      null,
      2,
    ),
  );
} catch (error) {
  writeFileSync(
    `${evidence}/result.json`,
    JSON.stringify(
      {
        result: "fail",
        stage,
        error: error.name,
        checks: ledger,
        timestamp: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
  console.error(
    `Deployment check failed at '${stage}' (${error.name}); private details were not logged.`,
  );
  process.exitCode = 1;
} finally {
  for (const context of contexts) await context.close();
  await browser.close();
}
