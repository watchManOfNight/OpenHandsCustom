import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { deploymentDirectory } from "./deployment-paths.mjs";
import {
  deploymentAccounts,
  loadDeploymentEnvironment,
  LEGACY_OPENHANDS_USERNAMES,
  OPENHANDS_ACCOUNT,
} from "./deployment-accounts.mjs";

/* Legacy CLI retained for standalone initialization. The deploy command calls
 * seedCasdoorUsers itself, so separate preparation steps are no longer needed. */
export function seedCasdoorUsers(directory, env = process.env) {
  const { user: openhandsUser, canvasAdmin, test } = deploymentAccounts(env);
  const file = join(directory, "init_data.json");
  const original = readFileSync(file, "utf8");
  const data = JSON.parse(original);
  // Keep an existing bootstrap file consistent with the intentional local
  // deployment policy: accept the configured short passwords.
  for (const organization of data.organizations ?? [])
    if (organization.name === OPENHANDS_ACCOUNT.organization)
      organization.passwordOptions = [];
  data.users ??= [];
  // A freshly initialized database must not recreate the renamed account.
  data.users = data.users.filter(
    (user) =>
      !(
        user.owner === OPENHANDS_ACCOUNT.organization &&
        LEGACY_OPENHANDS_USERNAMES.includes(user.name)
      ),
  );
  for (const account of [openhandsUser, canvasAdmin, test].filter(Boolean)) {
    let user = data.users.find(
      (user) =>
        user.owner === account.organization && user.name === account.username,
    );
    if (!user) {
      user = {
        owner: account.organization,
        name: account.username,
        id: randomUUID(),
        createdTime: new Date().toISOString(),
        type: "normal-user",
        displayName: account.username,
        email: `${account.username}@localhost.invalid`,
        isAdmin: false,
        signupApplication: account.application,
        isForbidden: false,
        isDeleted: false,
      };
      data.users.push(user);
    }
    user.password = account.password;
  }
  const updated = JSON.stringify(data, null, 2);
  if (updated !== original) writeFileSync(file, updated, { mode: 0o600 });
  return updated !== original;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const project = dirname(dirname(fileURLToPath(import.meta.url)));
  loadDeploymentEnvironment(project);
  seedCasdoorUsers(
    resolve(
      process.argv[2] ??
        join(
          deploymentDirectory(dirname(dirname(fileURLToPath(import.meta.url)))),
          "casdoor",
        ),
    ),
  );
  console.log(
    "Fixed OpenHands accounts prepared from environment; no passwords were printed.",
  );
}
