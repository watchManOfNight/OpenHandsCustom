import { readFileSync as readDefaults } from "node:fs";
import { randomBytes } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  chownSync,
  lstatSync,
  realpathSync,
} from "node:fs";
import { join } from "node:path";
import { dockerRequest } from "./docker-api.mjs";
import {
  createSandboxContainerConfig,
  SANDBOX_ROOT_ACCESS,
} from "../sandbox-mounts.mjs";

const defaults = JSON.parse(
  readDefaults(new URL("../../config/defaults.json", import.meta.url), "utf8"),
);

export class TenantSandboxes {
  #pending = new Map();
  constructor({ root, stateDir, image, managerContainer }) {
    this.root = root;
    this.stateDir = stateDir;
    this.image = image;
    this.managerContainer = managerContainer;
    mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  }
  async ensure(tenantId, origin) {
    if (!/^[a-f0-9]{64}$/.test(tenantId))
      throw new Error("Invalid tenant identity");
    if (!this.#pending.has(tenantId)) {
      const pending = this.#start(tenantId, origin).finally(() =>
        this.#pending.delete(tenantId),
      );
      this.#pending.set(tenantId, pending);
    }
    return this.#pending.get(tenantId);
  }
  async #start(tenantId, origin) {
    const directory = join(this.root, "users", tenantId);
    for (const path of [
      this.root,
      join(this.root, "users"),
      directory,
      join(directory, "workspace"),
      join(directory, "state"),
    ]) {
      mkdirSync(path, {
        recursive: true,
        mode: path === this.root ? 0o755 : 0o700,
      });
      if (!lstatSync(path).isDirectory() || realpathSync(path) !== path)
        throw new Error("Unsafe tenant directory");
    }
    for (const path of [join(directory, "workspace"), join(directory, "state")])
      chownSync(path, 10001, 10001);
    const manifest = join(this.stateDir, `${tenantId}.json`);
    let identity;
    try {
      identity = JSON.parse(readFileSync(manifest, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      identity = {
        apiKey: randomBytes(32).toString("hex"),
        encryptionKey: randomBytes(32).toString("hex"),
      };
      writeFileSync(`${manifest}.new`, JSON.stringify(identity), {
        mode: 0o600,
        flag: "wx",
      });
      renameSync(`${manifest}.new`, manifest);
    }
    const name = `oh-sandbox-${tenantId.slice(0, 40)}`;
    const network = `oh-tenant-${tenantId.slice(0, 40)}`;
    let inspect;
    try {
      inspect = await dockerRequest("GET", `/containers/${name}/json`);
    } catch (error) {
      if (error.statusCode !== 404) throw error;
    }
    if (!inspect) {
      try {
        await dockerRequest("POST", "/networks/create", {
          Name: network,
          Driver: "bridge",
          CheckDuplicate: true,
          Labels: { "dev.openhands.local-tenant": tenantId },
        });
      } catch (error) {
        if (error.statusCode !== 409) throw error;
      }
      const config = createSandboxContainerConfig({
        root: this.root,
        tenantId,
      });
      config.HostConfig.Mounts.push({
        Type: "bind",
        Source: join(directory, "state"),
        Target: "/home/openhands/.openhands",
        ReadOnly: false,
      });
      Object.assign(config.HostConfig, {
        NetworkMode: network,
        Memory: 4 * 1024 ** 3,
        NanoCpus: 2 * 1e9,
        PidsLimit: 512,
        ShmSize: 256 * 1024 ** 2,
        RestartPolicy: { Name: "unless-stopped" },
      });
      await dockerRequest("POST", `/containers/create?name=${name}`, {
        ...config,
        Image: this.image,
        Cmd: [
          "--host",
          "0.0.0.0",
          "--port",
          "8000",
          "--import-modules",
          "canvas_ui_tool",
        ],
        Env: [
          `OH_SESSION_API_KEYS_0=${identity.apiKey}`,
          `OH_SECRET_KEY=${identity.encryptionKey}`,
          "OH_PERSISTENCE_DIR=/home/openhands/.openhands",
          "OH_CONVERSATIONS_PATH=/home/openhands/.openhands/conversations",
          `OH_WORKSPACE_PATH=${config.WorkingDir}`,
          "OH_BASH_EVENTS_DIR=/home/openhands/.openhands/bash_events",
          "OH_ENABLE_VSCODE=true",
          `OH_VSCODE_PORT=${defaults.ports.vscode}`,
          `OH_VSCODE_BASE_PATH=${defaults.paths.vscodeBasePath}`,
          "OH_EXTRA_PYTHON_PATH=/canvas-tools",
          `OH_WEB_URL=${origin}`,
          "LOG_LEVEL=WARNING",
          // A root sandbox reads a workspace owned by the image user, which git
          // rejects as "dubious ownership" without this.
          ...(SANDBOX_ROOT_ACCESS
            ? [
                "GIT_CONFIG_COUNT=1",
                "GIT_CONFIG_KEY_0=safe.directory",
                "GIT_CONFIG_VALUE_0=*",
              ]
            : []),
        ],
        Labels: { "dev.openhands.local-tenant": tenantId },
      });
      inspect = await dockerRequest("GET", `/containers/${name}/json`);
    }
    if (inspect.Config.Labels?.["dev.openhands.local-tenant"] !== tenantId)
      throw new Error("Sandbox ownership mismatch");
    const net = await dockerRequest("GET", `/networks/${network}`);
    if (
      !Object.values(net.Containers ?? {}).some(
        (item) => item.Name === this.managerContainer,
      )
    ) {
      await dockerRequest("POST", `/networks/${network}/connect`, {
        Container: this.managerContainer,
      });
    }
    if (!inspect.State.Running)
      await dockerRequest("POST", `/containers/${name}/start`);
    const target = `http://${name}:8000`;
    // Only the manager joins each tenant's bridge. Sandboxes have no shared bridge.
    for (let attempt = 0; attempt < 120; attempt++) {
      try {
        const response = await fetch(`${target}/health`, {
          signal: AbortSignal.timeout(1500),
        });
        if (response.ok)
          return {
            target,
            editorTarget: `http://${name}:${defaults.ports.vscode}`,
            apiKey: identity.apiKey,
          };
      } catch {
        /* startup is asynchronous */
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    throw new Error("Sandbox did not become healthy");
  }
}
