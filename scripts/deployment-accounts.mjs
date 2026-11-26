import { loadEnvFile } from "node:process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Usernames are deployment identifiers fixed by this repository. Passwords are
// configurable through the environment.
export const ADMIN_ACCOUNT = Object.freeze({
  username: "admin",
  organization: "built-in",
  application: "app-built-in",
});
export const OPENHANDS_ACCOUNT = Object.freeze({
  username: "test",
  organization: "openhands",
  application: "app-openhands",
});
export const TEST_ACCOUNT = Object.freeze({
  username: "isolation-check",
  organization: "openhands",
  application: "app-openhands",
});
// Casdoor resolves Canvas logins within the OIDC application's organization,
// so the built-in administrator cannot sign in to /canvas/. This fixed account
// gives the Canvas administrator the same `admin/...` login inside openhands.
export const CANVAS_ADMIN_ACCOUNT = Object.freeze({
  username: "admin",
  organization: "openhands",
  application: "app-openhands",
});
// The ordinary account used to be named `developer`. The Casdoor API sync step
// renames that existing record in place so its user id and persisted workspace
// survive the rename; the legacy name must no longer authenticate.
export const LEGACY_OPENHANDS_USERNAMES = Object.freeze(["developer"]);
// This local test deployment deliberately accepts three-character passwords
// (for example 123) so the throwaway admin and user credentials are usable.
// Do not copy this weak minimum into a deployment reachable by untrusted users.
export const MINIMUM_PASSWORD_LENGTH = 3;
export function deploymentAccounts(env = process.env) {
  const read = (name) => {
    const password = env[name];
    if (
      typeof password !== "string" ||
      password.length < MINIMUM_PASSWORD_LENGTH ||
      /\s|\0/.test(password)
    )
      throw new Error(
        `${name} must contain at least ${MINIMUM_PASSWORD_LENGTH} characters without whitespace`,
      );
    return password;
  };
  return {
    admin: { ...ADMIN_ACCOUNT, password: read("CASDOOR_ADMIN_PASSWORD") },
    canvasAdmin: {
      ...CANVAS_ADMIN_ACCOUNT,
      password: read("CASDOOR_ADMIN_PASSWORD"),
    },
    user: { ...OPENHANDS_ACCOUNT, password: read("OPENHANDS_PASSWORD") },
    ...(env.OPENHANDS_TEST_PASSWORD
      ? { test: { ...TEST_ACCOUNT, password: read("OPENHANDS_TEST_PASSWORD") } }
      : {}),
  };
}
export function loadDeploymentEnvironment(root) {
  const file = join(root, ".env.deployment");
  if (existsSync(file)) loadEnvFile(file);
}
export function migrateDeploymentEnvironment(root, bootstrap) {
  const target = join(root, ".env.deployment");
  if (existsSync(target))
    throw new Error(".env.deployment already exists; it was not overwritten");
  const admin = readFileSync(
    join(bootstrap, "admin-password.txt"),
    "utf8",
  ).trim();
  const userFile = [OPENHANDS_ACCOUNT.username, ...LEGACY_OPENHANDS_USERNAMES]
    .map((name) => join(bootstrap, `${name}.json`))
    .find((file) => existsSync(file));
  if (!userFile)
    throw new Error("The legacy OpenHands account credentials were not found");
  const user = JSON.parse(readFileSync(userFile, "utf8"));
  const values = {
    CASDOOR_ADMIN_PASSWORD: admin,
    OPENHANDS_PASSWORD: user.password,
  };
  const testFile = join(bootstrap, `${TEST_ACCOUNT.username}.json`);
  if (existsSync(testFile))
    values.OPENHANDS_TEST_PASSWORD = JSON.parse(
      readFileSync(testFile, "utf8"),
    ).password;
  deploymentAccounts(values);
  // Legacy generated credentials use only base64url characters.
  if (Object.values(values).some((value) => !/^[A-Za-z0-9_-]+$/.test(value)))
    throw new Error(
      "Import these credentials into .env.deployment manually using quoted values",
    );
  writeFileSync(
    target,
    Object.entries(values)
      .map(([key, value]) => `${key}=${value}`)
      .join("\n") + "\n",
    { flag: "wx", mode: 0o600 },
  );
}
