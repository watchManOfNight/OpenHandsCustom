// Source deployment for local WSL Docker. Compose owns only the core services;
// the gateway continues to own dynamic per-user sandbox lifecycles.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareCasdoor } from "./prepare-casdoor.mjs";
import { seedCasdoorUsers } from "./seed-casdoor-local-users.mjs";
import { syncCasdoorPasswords } from "./sync-casdoor-passwords.mjs";
import { deploymentDirectory } from "./deployment-paths.mjs";
import {
  deploymentAccounts,
  loadDeploymentEnvironment,
  migrateDeploymentEnvironment,
} from "./deployment-accounts.mjs";
import { composeCommand } from "./compose-tool.mjs";
import { waitForHttp } from "./wait-for-http.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const command = args.find((arg) => !arg.startsWith("--")) ?? "up";
const component = args.filter((arg) => !arg.startsWith("--"))[1] ?? "all";
if (args.includes("--help")) {
  console.log(
    "node scripts/deploy-wsl.mjs [up|build|init|status|logs|restart|down|config|verify] [frontend|gateway|sandbox|all] [--skip-build] [--migrate-env]",
  );
  console.log(
    "Passwords: CASDOOR_ADMIN_PASSWORD and OPENHANDS_PASSWORD; optional OPENHANDS_TEST_PASSWORD. Reads .env.deployment, with shell exports taking precedence.",
  );
  process.exit(0);
}
if (
  ![
    "up",
    "build",
    "init",
    "status",
    "logs",
    "restart",
    "down",
    "config",
    "verify",
  ].includes(command)
)
  throw new Error("Unknown deployment command; use --help");
if (
  !(
    command === "logs"
      ? ["all", "frontend", "gateway", "casdoor", "init"]
      : ["all", "frontend", "gateway", "sandbox"]
  ).includes(component)
)
  throw new Error("Unknown build component; use frontend, gateway or sandbox");
if (
  args.some(
    (arg) =>
      arg.startsWith("--") && !["--skip-build", "--migrate-env"].includes(arg),
  )
)
  throw new Error("Unknown option; use --help");
const state = deploymentDirectory(root),
  bootstrap = join(state, "casdoor");
if (args.includes("--migrate-env"))
  migrateDeploymentEnvironment(root, bootstrap);
loadDeploymentEnvironment(root);
const accounts = deploymentAccounts(); // Fail before mutating deployment state.
const defaults = JSON.parse(
  readFileSync(join(root, "config/defaults.json"), "utf8"),
);
const run = (binary, parameters, options = {}) =>
  execFileSync(binary, parameters, { cwd: root, stdio: "inherit", ...options });
const docker = (...parameters) => run("docker", parameters);
function inspect(kind, name) {
  try {
    return JSON.parse(
      run("docker", [kind, "inspect", name], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }),
    )[0];
  } catch {
    return null;
  }
}
docker("info", "--format", "{{.ServerVersion}}");
const compose = composeCommand(root);
const composeEnv = {
  CASDOOR_IMAGE: `${defaults.images.casdoor}:v${defaults.versions.casdoor}`,
  // A locally built agent-server image (for example one carrying a not yet
  // released endpoint) must be usable without editing the pinned version, so a
  // caller can pin the sandbox base image for one deployment run.
  AGENT_SERVER_IMAGE:
    process.env.AGENT_SERVER_IMAGE?.trim() ||
    `${defaults.images.agentServer}:${defaults.versions.agentServer}-python`,
  CANVAS_PORT: String(defaults.ports.proxy),
  CASDOOR_PORT: String(defaults.ports.casdoor),
  CANVAS_BASE_PATH: defaults.paths.canvasBasePath,
  SANDBOX_ROOT_ACCESS: process.env.SANDBOX_ROOT_ACCESS?.trim() ?? "",
  BOOTSTRAP_DIR: bootstrap,
};
mkdirSync(state, { recursive: true, mode: 0o700 });
const composeEnvPath = join(state, "compose.env");
writeFileSync(
  composeEnvPath,
  Object.entries(composeEnv)
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
    .join("\n") + "\n",
  { mode: 0o600 },
);
const dc = (...parameters) =>
  run(
    compose[0],
    [
      ...compose.slice(1),
      "--project-directory",
      root,
      "--env-file",
      composeEnvPath,
      "-f",
      join(root, "docker-compose.wsl.yml"),
      ...parameters,
    ],
    { env: { ...process.env, ...composeEnv } },
  );

if (["init", "build", "up"].includes(command)) {
  prepareCasdoor(bootstrap);
  const seeded = seedCasdoorUsers(bootstrap);
  dc("config", "--quiet");
  if (!inspect("network", "openhands-control"))
    docker("network", "create", "openhands-control");
  for (const volume of [
    "openhands-casdoor-data",
    "openhands-casdoor-sessions",
    "openhands-control-plane-state",
  ]) {
    if (!inspect("volume", volume)) docker("volume", "create", volume);
  }
  if (command === "init") {
    console.log(
      `Bootstrap and Compose configuration prepared. Fixed accounts: ${accounts.admin.username} / ${accounts.user.username}. Passwords were read from environment.`,
    );
    process.exit(0);
  }
  if (command === "build" || !args.includes("--skip-build")) {
    if (["all", "frontend"].includes(component))
      docker(
        "build",
        "-f",
        "docker/Dockerfile.frontend",
        "--build-arg",
        `VITE_BASE_PATH=${defaults.paths.canvasBasePath}`,
        "-t",
        "openhands-custom-frontend:local",
        ".",
      );
    if (["all", "sandbox"].includes(component))
      docker(
        "build",
        "-f",
        "docker/Dockerfile.sandbox",
        "--build-arg",
        `AGENT_SERVER_IMAGE=${composeEnv.AGENT_SERVER_IMAGE}`,
        "-t",
        "openhands-custom-sandbox:local",
        ".",
      );
    if (["all", "gateway"].includes(component))
      docker(
        "build",
        "-f",
        "docker/control-plane/Dockerfile",
        "-t",
        "openhands-custom-control-plane:local",
        ".",
      );
  }
  if (command === "build") process.exit(0);
  // Adopt only this session's earlier non-Compose deployment. Data lives in
  // external named volumes and user bind mounts, so adoption preserves it.
  const legacy = [
    "openhands-casdoor",
    "openhands-custom-frontend",
    "openhands-control-plane",
  ]
    .map((name) => ({ name, container: inspect("container", name) }))
    .filter(
      ({ container }) =>
        container &&
        container.Config.Labels?.["com.docker.compose.project"] !==
          "openhands-wsl",
    );
  for (const { name, container } of legacy) {
    const ours =
      container.Config.Labels?.["dev.openhands.local-deployment"] ===
        "wsl-casdoor" ||
      (name === "openhands-casdoor" &&
        container.Config.Image.startsWith(`${defaults.images.casdoor}:`) &&
        container.Mounts.some(
          (mount) =>
            mount.Destination === "/bootstrap" && mount.Source === bootstrap,
        ));
    if (!ours)
      throw new Error(`Refusing to replace unmanaged container ${name}`);
  }
  for (const { name } of legacy) {
    docker("stop", name);
    docker("rm", name);
  }
  dc("up", "-d", "--no-build", "--wait", "--wait-timeout", "180");
  if (seeded && !legacy.some(({ name }) => name === "openhands-casdoor")) {
    dc("restart", "casdoor");
    dc("up", "-d", "--no-build", "--wait", "--wait-timeout", "180");
  }
  if (await syncCasdoorPasswords(bootstrap)) {
    dc("restart", "gateway");
    dc("up", "-d", "--no-build", "--wait", "--wait-timeout", "180");
  }
  console.log(
    `OpenHands: http://localhost:${defaults.ports.proxy}${defaults.paths.canvasBasePath}/ (${accounts.user.username})`,
  );
  console.log(
    `Casdoor: http://localhost:${defaults.ports.casdoor}/ (built-in/admin). Passwords come from environment and were not printed.`,
  );
} else if (command === "status") {
  dc("ps");
  docker(
    "ps",
    "--filter",
    "label=dev.openhands.local-tenant",
    "--format",
    "{{.Names}} {{.Status}}",
  );
} else if (command === "config") {
  dc("config", "--quiet");
  console.log("Compose configuration is valid; secrets were not rendered.");
} else if (command === "logs")
  dc("logs", "--tail", "100", ...(component === "all" ? [] : [component]));
else if (command === "restart") {
  dc("restart");
  dc("up", "-d", "--no-build", "--wait", "--wait-timeout", "180");
} else if (command === "down") {
  dc("down");
  const names = run(
    "docker",
    [
      "ps",
      "--filter",
      "label=dev.openhands.local-tenant",
      "--format",
      "{{.Names}}",
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  )
    .trim()
    .split("\n");
  for (const name of names)
    if (/^oh-sandbox-[a-f0-9]{40}$/.test(name)) docker("stop", name);
  console.log(
    "Services and user sandboxes stopped. All user data and external volumes were retained.",
  );
} else if (command === "verify") {
  if (!accounts.test)
    throw new Error(
      "Set OPENHANDS_TEST_PASSWORD to enable the fixed isolation-check verification user",
    );
  if (inspect("container", "openhands-deployment-browser"))
    throw new Error(
      "An existing verification browser must be stopped and removed before this run",
    );
  docker(
    "run",
    "-d",
    "--name",
    "openhands-deployment-browser",
    "--network",
    "host",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges:true",
    "--entrypoint",
    "chromium",
    composeEnv.AGENT_SERVER_IMAGE,
    "--headless",
    "--no-sandbox",
    "--disable-dev-shm-usage",
    "--remote-debugging-port=19222",
    "--user-data-dir=/tmp/openhands-deployment-check",
    "about:blank",
  );
  try {
    await waitForHttp("http://127.0.0.1:19222/json/version");
    run(process.execPath, ["docker/checks/deployment-browser.mjs"]);
  } finally {
    docker("stop", "openhands-deployment-browser");
    docker("rm", "openhands-deployment-browser");
  }
}
