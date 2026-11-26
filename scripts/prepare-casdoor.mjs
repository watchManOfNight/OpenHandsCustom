// Prepare a fresh, local Casdoor instance without printing credentials.
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, join, dirname } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { deploymentDirectory } from "./deployment-paths.mjs";
import {
  deploymentAccounts,
  loadDeploymentEnvironment,
} from "./deployment-accounts.mjs";
const defaults = JSON.parse(
  readFileSync(new URL("../config/defaults.json", import.meta.url), "utf8"),
);

export function prepareCasdoor(
  directory,
  {
    origin = `http://localhost:${defaults.ports.casdoor}`,
    callback = `http://localhost:${defaults.ports.proxy}/auth/callback`,
    env = process.env,
  } = {},
) {
  deploymentAccounts(env);
  const root = resolve(directory);
  const credentialsFile = join(root, "client.json");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (existsSync(credentialsFile)) {
    const previous = JSON.parse(readFileSync(credentialsFile, "utf8"));
    if (previous.issuer !== origin || previous.callback !== callback) {
      throw new Error(
        "Existing Casdoor origins differ; migrate them explicitly before restarting",
      );
    }
    writeCasdoorEnvironment(root, origin);
    return root;
  }
  const clientId = randomBytes(18).toString("hex");
  const clientSecret = randomBytes(32).toString("hex");
  const keyPath = join(root, "jwt-key.pem");
  const certPath = join(root, "jwt-cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:3072",
      "-noenc",
      "-days",
      "3650",
      "-subj",
      "/CN=OpenHands Local Login",
      "-keyout",
      keyPath,
      "-out",
      certPath,
    ],
    { stdio: "pipe" },
  );
  const write = (name, contents) =>
    writeFileSync(join(root, name), contents, { mode: 0o600, flag: "wx" });
  const data = {
    organizations: [
      {
        owner: "admin",
        name: "openhands",
        displayName: "OpenHands",
        passwordType: "bcrypt",
        // Local test deployment: no minimum-length policy, so the throwaway
        // three-character passwords set by the environment are accepted.
        passwordOptions: [],
        languages: ["zh", "en"],
        defaultApplication: "app-openhands",
        isProfilePublic: false,
      },
    ],
    applications: [
      {
        owner: "admin",
        name: "app-openhands",
        displayName: "OpenHands",
        organization: "openhands",
        cert: "cert-openhands",
        clientId,
        clientSecret,
        enablePassword: true,
        enableSignUp: false,
        enableSigninSession: true,
        signinMethods: [
          { name: "Password", displayName: "Password", rule: "All" },
        ],
        grantTypes: ["authorization_code", "refresh_token"],
        redirectUris: [callback],
        tokenFormat: "JWT",
        expireInHours: 8,
        signupItems: [
          { name: "ID", rule: "Random", required: true, visible: false },
          { name: "Username", required: true, visible: true },
          { name: "Password", required: true, visible: true },
        ],
        homepageUrl: `${new URL(callback).origin}${defaults.paths.canvasBasePath}/`,
      },
    ],
    certs: [
      {
        owner: "admin",
        name: "cert-openhands",
        displayName: "OpenHands signing key",
        scope: "JWT",
        type: "x509",
        cryptoAlgorithm: "RS256",
        bitSize: 3072,
        expireInYears: 10,
        certificate: readFileSync(certPath, "utf8"),
        privateKey: readFileSync(keyPath, "utf8"),
      },
    ],
  };
  write("init_data.json", JSON.stringify(data, null, 2));
  writeCasdoorEnvironment(root, origin);
  // Keep initialization credentials in the environment supplied to Casdoor;
  // do not create additional plaintext password files.
  // This marker is written last. A partial setup fails rather than replacing keys.
  write(
    "client.json",
    JSON.stringify(
      { issuer: origin, clientId, clientSecret, callback },
      null,
      2,
    ),
  );
  return root;
}

function writeCasdoorEnvironment(root, origin) {
  writeFileSync(
    join(root, "casdoor.env"),
    [
      "driverName=sqlite",
      "dataSourceName=file:/data/casdoor.db?cache=shared",
      "dbName=casdoor",
      "runmode=prod",
      `origin=${origin}`,
      "initDataFile=/bootstrap/init_data.json",
      "initDataNewOnly=true",
      "defaultLanguage=zh",
      "disableVersionCheck=true",
      "disableUpgrade=true",
      "socks5Proxy=",
      "",
    ].join("\n"),
    { mode: 0o600 },
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
  loadDeploymentEnvironment(projectRoot);
  const directory = prepareCasdoor(
    process.argv[2] ?? join(deploymentDirectory(projectRoot), "casdoor"),
  );
  console.log(
    `Casdoor bootstrap prepared in ${directory}. Credentials were not printed.`,
  );
}
