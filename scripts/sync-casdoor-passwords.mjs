import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  deploymentAccounts,
  loadDeploymentEnvironment,
  LEGACY_OPENHANDS_USERNAMES,
} from "./deployment-accounts.mjs";
import { deploymentDirectory } from "./deployment-paths.mjs";

// This state remembers last-applied credentials to authenticate a rotation.
// Desired passwords always come from environment, never this cache.
export async function syncCasdoorPasswords(
  directory,
  env = process.env,
  fetcher = fetch,
) {
  const desired = deploymentAccounts(env);
  const stateFile = join(directory, "passwords-applied.json");
  const issuer = JSON.parse(
    readFileSync(join(directory, "client.json"), "utf8"),
  ).issuer;
  let previous = {};
  if (existsSync(stateFile))
    previous = JSON.parse(readFileSync(stateFile, "utf8"));
  else {
    if (existsSync(join(directory, "admin-password.txt")))
      previous.admin = readFileSync(
        join(directory, "admin-password.txt"),
        "utf8",
      ).trim();
    for (const [key, account] of Object.entries(desired)) {
      const old = join(directory, `${account.username}.json`);
      if (key !== "admin" && existsSync(old))
        previous[key] = JSON.parse(readFileSync(old, "utf8")).password;
    }
    // Older bootstrap directories used the legacy account name for the file.
    for (const name of LEGACY_OPENHANDS_USERNAMES) {
      const old = join(directory, `${name}.json`);
      if (!previous.user && existsSync(old))
        previous.user = JSON.parse(readFileSync(old, "utf8")).password;
    }
  }
  const request = async (path, body, cookie = "", form = false) => {
    const response = await fetcher(new URL(path, issuer), {
      method: "POST",
      headers: {
        "Content-Type": form
          ? "application/x-www-form-urlencoded"
          : "application/json",
        Origin: issuer,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: form ? new URLSearchParams(body) : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const data = await response.json();
    return { response, ok: response.ok && data.status === "ok", data };
  };
  const login = (password, account = desired.admin) =>
    request("/api/login", {
      ...account,
      password,
      type: "login",
      signinMethod: "Password",
    });
  let authentication = await login(previous.admin ?? desired.admin.password);
  let adminAlreadyDesired =
    (previous.admin ?? desired.admin.password) === desired.admin.password;
  if (
    !authentication.ok &&
    previous.admin &&
    previous.admin !== desired.admin.password
  ) {
    authentication = await login(desired.admin.password);
    adminAlreadyDesired = authentication.ok;
  }
  if (!authentication.ok)
    throw new Error(
      "Cannot authenticate Casdoor admin for password synchronization; check the environment and last-applied state",
    );
  const cookie = authentication.response.headers
    .getSetCookie()
    .map((value) => value.split(";", 1)[0])
    .join("; ");
  if (!cookie)
    throw new Error("Casdoor did not return an administrative session");
  const get = async (path) => {
    const response = await fetcher(new URL(path, issuer), {
      method: "GET",
      headers: { Origin: issuer, Cookie: cookie },
      signal: AbortSignal.timeout(15000),
    });
    const data = await response.json();
    return { response, ok: response.ok && data.status === "ok", data };
  };
  const save = () => {
    writeFileSync(`${stateFile}.new`, JSON.stringify(previous), {
      mode: 0o600,
    });
    renameSync(`${stateFile}.new`, stateFile);
  };
  // Local test deployment: the configured passwords are shorter than Casdoor's
  // default organization policy. Relax it so set-password accepts them.
  const relaxPasswordPolicy = async (organizationId) => {
    const organization = await get(
      `/api/get-organization?id=${encodeURIComponent(organizationId)}`,
    );
    if (!organization.ok)
      throw new Error(`Casdoor did not return organization ${organizationId}`);
    const current = organization.data.data;
    if (
      !Array.isArray(current.passwordOptions) ||
      current.passwordOptions.length === 0
    )
      return false;
    const update = await request(
      `/api/update-organization?id=${encodeURIComponent(organizationId)}`,
      { ...current, passwordOptions: [] },
      cookie,
    );
    if (!update.ok)
      throw new Error(
        `Casdoor refused the password policy update for ${organizationId}`,
      );
    return true;
  };
  const getUser = async (account) => {
    const result = await get(
      `/api/get-user?id=${encodeURIComponent(`${account.organization}/${account.username}`)}`,
    );
    return result.ok ? result.data.data : null;
  };
  const findUser = async (organization, username) => {
    const result = await get(
      `/api/get-user?id=${encodeURIComponent(`${organization}/${username}`)}`,
    );
    return result.ok ? result.data.data : null;
  };
  const sanitize = (user) => {
    const body = { ...user };
    for (const field of [
      "password",
      "passwordSalt",
      "passwordType",
      "hash",
      "preHash",
      "accessToken",
      "originalToken",
      "originalRefreshToken",
    ])
      delete body[field];
    return body;
  };
  const renameUser = async (user, username) => {
    const rename = await request(
      `/api/update-user?id=${encodeURIComponent(`${user.owner}/${user.name}`)}`,
      {
        ...sanitize(user),
        name: username,
        displayName: username,
        email: `${username}@localhost.invalid`,
      },
      cookie,
    );
    if (!rename.ok)
      throw new Error(`Casdoor refused to rename a legacy fixed account`);
  };
  const deleteUser = async (user) => {
    const removal = await request(
      "/api/delete-user",
      { owner: user.owner, name: user.name },
      cookie,
    );
    if (!removal.ok)
      throw new Error("Casdoor refused to remove a legacy fixed account");
  };
  const addUser = async (account) => {
    const addition = await request(
      "/api/add-user",
      {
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
        password: account.password,
      },
      cookie,
    );
    if (!addition.ok)
      throw new Error(
        `Casdoor refused to create the fixed ${account.username} account`,
      );
  };
  // Reconcile usernames before rotating passwords. Renaming the legacy record
  // keeps its Casdoor id, so the OIDC subject and tenant workspace stay stable.
  const ensureAccount = async (account, legacyUsernames) => {
    let existing = await getUser(account);
    let changed = false;
    for (const legacy of legacyUsernames) {
      const stale = await findUser(account.organization, legacy);
      if (!stale) continue;
      if (existing) {
        // The fixed name already exists, typically because Casdoor imported
        // the new init data before this sync ran. Keep the legacy identity:
        // park the newcomer, move the legacy record into the fixed name, then
        // remove the newcomer so the older workspace is reused.
        const parked = `${account.username}-replaced-${randomUUID()}`;
        await renameUser(existing, parked);
        await renameUser(stale, account.username);
        await deleteUser({ owner: existing.owner, name: parked });
      } else await renameUser(stale, account.username);
      existing = stale;
      changed = true;
    }
    if (!existing) {
      await addUser(account);
      changed = true;
    }
    return changed;
  };
  let changed = false;
  changed =
    (await relaxPasswordPolicy("admin/built-in")) || changed;
  changed = (await relaxPasswordPolicy("admin/openhands")) || changed;
  for (const key of ["user", "test", "canvasAdmin", "admin"]) {
    const account = desired[key];
    if (!account) continue;
    if (key !== "admin")
      changed =
        (await ensureAccount(
          account,
          key === "user" ? LEGACY_OPENHANDS_USERNAMES : [],
        )) || changed;
    if (
      previous[key] !== account.password &&
      !(key === "admin" && adminAlreadyDesired) &&
      !(key !== "admin" && (await login(account.password, account)).ok)
    ) {
      const update = await request(
        "/api/set-password",
        {
          userOwner: account.organization,
          userName: account.username,
          oldPassword: "",
          newPassword: account.password,
        },
        cookie,
        true,
      );
      if (!update.ok)
        throw new Error(
          `Casdoor refused password update for fixed ${key} account; no credentials were logged`,
        );
      changed = true;
      if (key !== "admin" && !(await login(account.password, account)).ok)
        throw new Error(
          `Casdoor password verification failed for fixed ${key} account`,
        );
    }
    previous[key] = account.password;
    save();
  }
  // The ordinary account no longer exists under its legacy key.
  if ("developer" in previous) {
    delete previous.developer;
    save();
  }
  if (!(await login(desired.admin.password)).ok)
    throw new Error("Casdoor administrative password verification failed");
  return changed;
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const project = resolve(".");
  loadDeploymentEnvironment(project);
  await syncCasdoorPasswords(join(deploymentDirectory(project), "casdoor"));
  console.log(
    "Fixed account passwords synchronized from environment; no credentials were printed.",
  );
}
