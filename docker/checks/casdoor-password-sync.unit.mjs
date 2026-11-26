import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { syncCasdoorPasswords } from "../../scripts/sync-casdoor-passwords.mjs";

test("environment password updates rename the legacy account, preserve identities, are idempotent and recover a completed admin change", async () => {
  const directory = mkdtempSync(join(tmpdir(), "openhands-password-sync-"));
  const env = {
    CASDOOR_ADMIN_PASSWORD: "new-admin-password",
    OPENHANDS_PASSWORD: "new-user-password",
  };
  const passwords = {
    "built-in/admin": "old-admin-password",
    "openhands/developer": "old-user-password",
    "openhands/test": "new-user-password",
  };
  const users = new Map([
    [
      "developer",
      {
        owner: "openhands",
        name: "developer",
        id: "fixed-user-id",
        displayName: "developer",
        email: "developer@localhost.invalid",
      },
    ],
    [
      "test",
      {
        owner: "openhands",
        name: "test",
        id: "transient-user-id",
        displayName: "test",
        email: "test@localhost.invalid",
      },
    ],
  ]);
  const organizations = {
    "admin/built-in": {
      owner: "admin",
      name: "built-in",
      passwordOptions: ["AtLeast6"],
    },
    "admin/openhands": {
      owner: "admin",
      name: "openhands",
      passwordOptions: ["AtLeast8"],
    },
  };
  let updates = 0;
  writeFileSync(
    join(directory, "client.json"),
    JSON.stringify({ issuer: "http://localhost:8002" }),
  );
  writeFileSync(
    join(directory, "passwords-applied.json"),
    JSON.stringify({
      admin: passwords["built-in/admin"],
      user: passwords["openhands/developer"],
    }),
  );
  const fetcher = async (url, options) => {
    if (url.pathname === "/api/login") {
      const body = JSON.parse(options.body);
      const valid =
        passwords[`${body.organization}/${body.username}`] === body.password;
      return new Response(JSON.stringify({ status: valid ? "ok" : "error" }), {
        headers: valid
          ? { "Set-Cookie": "casdoor_session_id=unit-session; HttpOnly" }
          : {},
      });
    }
    assert.equal(options.headers.Cookie, "casdoor_session_id=unit-session");
    if (url.pathname === "/api/get-organization") {
      const organization = organizations[url.searchParams.get("id")];
      return Response.json({
        status: organization ? "ok" : "error",
        data: organization ?? null,
      });
    }
    if (url.pathname === "/api/update-organization") {
      organizations[url.searchParams.get("id")] = JSON.parse(options.body);
      return Response.json({ status: "ok" });
    }
    if (url.pathname === "/api/get-user") {
      const user = users.get(url.searchParams.get("id").split("/")[1]);
      return Response.json({ status: user ? "ok" : "error", data: user ?? null });
    }
    if (url.pathname === "/api/update-user") {
      const previousName = url.searchParams.get("id").split("/")[1];
      const body = JSON.parse(options.body);
      const previous = users.get(previousName);
      users.delete(previousName);
      passwords[`${body.owner}/${body.name}`] =
        passwords[`${body.owner}/${previousName}`];
      delete passwords[`${body.owner}/${previousName}`];
      users.set(body.name, { ...previous, ...body });
      return Response.json({ status: "ok" });
    }
    if (url.pathname === "/api/delete-user") {
      const body = JSON.parse(options.body);
      users.delete(body.name);
      delete passwords[`${body.owner}/${body.name}`];
      return Response.json({ status: "ok" });
    }
    if (url.pathname === "/api/add-user") {
      const body = JSON.parse(options.body);
      users.set(body.name, body);
      passwords[`${body.owner}/${body.name}`] = body.password;
      return Response.json({ status: "ok" });
    }
    if (url.pathname === "/api/set-password") {
      const body = new URLSearchParams(options.body);
      assert.equal(body.get("oldPassword"), "");
      passwords[`${body.get("userOwner")}/${body.get("userName")}`] =
        body.get("newPassword");
      updates++;
      return Response.json({ status: "ok" });
    }
    assert.fail(`Unexpected Casdoor request ${url.pathname}`);
  };
  try {
    assert.equal(await syncCasdoorPasswords(directory, env, fetcher), true);
    assert.equal(updates, 2);
    assert.equal(users.get("test").id, "fixed-user-id");
    assert.deepEqual([...users.keys()].sort(), ["admin", "test"]);
    assert.deepEqual(
      Object.values(organizations).map((org) => org.passwordOptions),
      [[], []],
    );
    assert.equal(await syncCasdoorPasswords(directory, env, fetcher), false);
    assert.equal(updates, 2);
    // Simulate losing only the final local acknowledgement after the server
    // already updated both passwords. Recovery must not reset them again.
    writeFileSync(
      join(directory, "passwords-applied.json"),
      JSON.stringify({
        admin: "old-admin-password",
        user: "old-user-password",
      }),
    );
    await syncCasdoorPasswords(directory, env, fetcher);
    assert.equal(updates, 2);
    assert.deepEqual(
      JSON.parse(
        readFileSync(join(directory, "passwords-applied.json"), "utf8"),
      ),
      {
        admin: env.CASDOOR_ADMIN_PASSWORD,
        canvasAdmin: env.CASDOOR_ADMIN_PASSWORD,
        user: env.OPENHANDS_PASSWORD,
      },
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
