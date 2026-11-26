import assert from "node:assert/strict";
import { test } from "node:test";
import { deploymentAccounts } from "../../scripts/deployment-accounts.mjs";

test("passwords are required from environment, with optional isolation account", () => {
  assert.throws(() => deploymentAccounts({}), /CASDOOR_ADMIN_PASSWORD/);
  assert.throws(
    () =>
      deploymentAccounts({ CASDOOR_ADMIN_PASSWORD: "example-admin-password" }),
    /OPENHANDS_PASSWORD/,
  );
  const env = {
    CASDOOR_ADMIN_PASSWORD: "example-admin-password",
    OPENHANDS_PASSWORD: "example-user-password",
  };
  const accounts = deploymentAccounts(env);
  assert.equal(accounts.admin.password, env.CASDOOR_ADMIN_PASSWORD);
  assert.equal(accounts.user.password, env.OPENHANDS_PASSWORD);
  assert.equal(accounts.test, undefined);
  // This local test deployment intentionally accepts weak three-character
  // passwords; whitespace is still rejected.
  assert.equal(
    deploymentAccounts({
      CASDOOR_ADMIN_PASSWORD: "123",
      OPENHANDS_PASSWORD: "123",
    }).admin.password,
    "123",
  );
  assert.equal(
    deploymentAccounts({
      ...env,
      OPENHANDS_TEST_PASSWORD: "example-test-password",
    }).test.password,
    "example-test-password",
  );
  assert.throws(() =>
    deploymentAccounts({ ...env, OPENHANDS_PASSWORD: "line\nbreak-password" }),
  );
});
