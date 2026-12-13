// Local deployment gateway. Agent Server REST/WS contracts are forwarded unchanged.
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createProxyServer } from "httpxy";
import * as oidc from "openid-client";
import { cookieValue, SessionStore, tenantOrigin } from "./sessions.mjs";
import { TenantSandboxes } from "./tenants.mjs";
import { tenantDirectoryId } from "../sandbox-mounts.mjs";

const credentials = JSON.parse(
  readFileSync(
    process.env.OIDC_CLIENT_FILE ?? "/bootstrap/client.json",
    "utf8",
  ),
);
const origin = new URL(credentials.callback).origin;
if (
  new URL(origin).protocol !== "https:" &&
  !(
    new URL(origin).protocol === "http:" &&
    new URL(origin).hostname === "localhost"
  )
)
  throw new Error("HTTP is supported only for local WSL deployment");
const issuer = new URL(credentials.issuer);
const internalIssuer = new URL(
  process.env.OIDC_INTERNAL_ORIGIN ?? credentials.issuer,
);
const cookieName = "oh_local_session";
const secure = origin.startsWith("https://") ? "; Secure" : "";
const cookie = (name, value, age) =>
  `${name}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${age}${secure}`;
const sessions = new SessionStore();
const transactions = new SessionStore();
const tickets = new SessionStore();
const connections = new Map();
const config = await oidc.discovery(
  issuer,
  credentials.clientId,
  credentials.clientSecret,
  undefined,
  {
    execute: [
      ...(issuer.protocol === "http:" ? [oidc.allowInsecureRequests] : []),
      oidc.enableNonRepudiationChecks,
    ],
    [oidc.customFetch]: (url, options) => {
      const target = new URL(url);
      if (target.origin !== issuer.origin)
        throw new Error(
          "OIDC endpoint origin differs from configured provider",
        );
      target.host = internalIssuer.host;
      target.protocol = internalIssuer.protocol;
      return fetch(target, { ...options, signal: AbortSignal.timeout(15000) });
    },
  },
);
const defaults = JSON.parse(
  readFileSync(new URL("../../config/defaults.json", import.meta.url), "utf8"),
);
const sandboxes = new TenantSandboxes({
  root: "/opt/openhands",
  stateDir: "/var/lib/openhands-control-plane",
  image: process.env.SANDBOX_IMAGE ?? "openhands-custom-sandbox:local",
  managerContainer: process.env.MANAGER_CONTAINER ?? "openhands-control-plane",
});
const frontend =
  process.env.FRONTEND_URL ?? "http://openhands-custom-frontend:3001";
const proxy = createProxyServer({
  ws: true,
  changeOrigin: false,
  xfwd: false,
  proxyTimeout: 0,
});
proxy.on("proxyRes", (upstream) => {
  // A provider's permissive localhost CORS must not cross tenant origins.
  for (const name of Object.keys(upstream.headers))
    if (name.startsWith("access-control-")) delete upstream.headers[name];
});
proxy.on("error", (_error, _req, output) => {
  if (output?.writeHead && !output.headersSent)
    output.writeHead(502).end("Upstream unavailable");
  else output?.destroy();
});
const json = (res, status, body) => {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(body));
};
const redirect = (res, to, cookies = []) => {
  res.writeHead(303, {
    Location: to,
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "Set-Cookie": cookies,
  });
  res.end();
};
const scriptLiteral = (value) =>
  JSON.stringify(value).replaceAll("<", "\\u003c");
function requestUrl(req) {
  const host = req.headers.host;
  if (!host || !/^[a-z0-9.:-]+$/i.test(host)) throw new Error("Invalid host");
  return new URL(req.url, `${new URL(origin).protocol}//${host}`);
}
function authenticate(req, url) {
  const token = cookieValue(req.headers.cookie, cookieName);
  const session = sessions.get(token);
  if (!session || tenantOrigin(origin, session.tenantId) !== url.origin)
    return null;
  if (req.headers.origin && req.headers.origin !== url.origin) return null;
  if (
    !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
    req.headers.origin !== url.origin
  )
    return null;
  return { ...session, token };
}
function track(session, connection) {
  if (!connections.has(session.token))
    connections.set(session.token, new Set());
  const active = connections.get(session.token);
  active.add(connection);
  const remove = () => {
    active.delete(connection);
    if (!active.size) connections.delete(session.token);
  };
  connection.once("close", remove);
  connection.once("finish", remove);
}
function stripClientAuth(req, apiKey) {
  for (const header of Object.keys(req.headers)) {
    if (
      header === "cookie" ||
      header === "authorization" ||
      header.startsWith("x-forwarded-") ||
      header.startsWith("x-auth-") ||
      header === "x-session-api-key"
    )
      delete req.headers[header];
  }
  req.headers["x-session-api-key"] = apiKey;
}
function isEditorPath(path) {
  const prefix = defaults.paths.vscodeBasePath;
  return path === prefix || path.startsWith(prefix + "/");
}
function editorRequest(req, url) {
  // Preserve the prefix expected by the Agent Server editor auth adapter.
  req.url = url.pathname + url.search;
  req.headers["x-forwarded-host"] = url.host;
  req.headers["x-forwarded-proto"] = url.protocol.slice(0, -1);
}
async function handler(req, res) {
  const url = requestUrl(req);
  if (url.origin === origin && url.pathname === "/health")
    return json(res, 200, { status: "ok" });
  if (url.origin === origin && url.pathname === "/auth/login") {
    const verifier = oidc.randomPKCECodeVerifier();
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    const transaction = transactions.issue(
      { verifier, state, nonce },
      5 * 60000,
    );
    const login = oidc.buildAuthorizationUrl(config, {
      redirect_uri: credentials.callback,
      scope: "openid profile email",
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: "S256",
      state,
      nonce,
    });
    return redirect(res, login.href, [
      cookie("oh_login_transaction", transaction, 300),
    ]);
  }
  if (url.origin === origin && url.pathname === "/auth/callback") {
    const transaction = transactions.take(
      cookieValue(req.headers.cookie, "oh_login_transaction"),
    );
    if (!transaction)
      return json(res, 401, { error: "Login transaction expired" });
    const tokens = await oidc.authorizationCodeGrant(config, url, {
      pkceCodeVerifier: transaction.verifier,
      expectedState: transaction.state,
      expectedNonce: transaction.nonce,
      idTokenExpected: true,
    });
    const claims = tokens.claims();
    if (!claims?.sub || claims.isForbidden || claims.isDeleted)
      return json(res, 403, { error: "Account unavailable" });
    const tenantId = tenantDirectoryId(credentials.issuer, claims.sub);
    const destination = tenantOrigin(origin, tenantId);
    const lifetime = Math.min(3600000, claims.exp * 1000 - Date.now());
    if (!(lifetime > 0)) return json(res, 401, { error: "Login expired" });
    const ticket = tickets.issue({ tenantId, lifetime }, 30000);
    return redirect(res, `${destination}/auth/complete?ticket=${ticket}`, [
      cookie("oh_login_transaction", "", 0),
    ]);
  }
  if (url.pathname === "/auth/complete") {
    const ticket = tickets.get(url.searchParams.get("ticket"));
    if (!ticket || tenantOrigin(origin, ticket.tenantId) !== url.origin)
      return json(res, 401, { error: "Login handoff unavailable" });
    tickets.take(url.searchParams.get("ticket"));
    const token = sessions.issue(
      { tenantId: ticket.tenantId },
      ticket.lifetime,
    );
    return redirect(res, `${url.origin}${defaults.paths.canvasBasePath}/`, [
      cookie(cookieName, token, Math.floor(ticket.lifetime / 1000)),
    ]);
  }
  const session = authenticate(req, url);
  if (!session) {
    if (
      req.method === "GET" &&
      (url.pathname === "/" ||
        url.pathname.startsWith(`${defaults.paths.canvasBasePath}/`))
    )
      return redirect(res, `${origin}/auth/login`);
    return json(res, 401, { error: "Casdoor login required" });
  }
  if (url.pathname === "/auth/logout") {
    if (req.method === "GET") {
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy":
          "default-src 'none'; form-action 'self'; frame-ancestors 'none'",
      });
      return res.end(
        '<!doctype html><meta charset="utf-8"><title>OpenHands</title><form method="post"><button type="submit">退出登录</button></form>',
      );
    }
    if (req.method !== "POST")
      return json(res, 405, { error: "POST required" });
    sessions.remove(session.token);
    for (const connection of connections.get(session.token) ?? [])
      connection.destroy();
    connections.delete(session.token);
    return redirect(res, `${origin}/auth/login`, [cookie(cookieName, "", 0)]);
  }
  if (req.method === "OPTIONS")
    return json(res, 403, { error: "Cross-origin API access is disabled" });
  const sandbox = await sandboxes.ensure(session.tenantId, url.origin);
  const backendPath =
    /^\/(?:api|sockets|server_info|alive|health|ready|docs|redoc|openapi\.json)(?:\/|$)/.test(
      url.pathname,
    );
  if (url.pathname.startsWith("/api/automation"))
    return json(res, 503, {
      error: "Automation service is not configured for this deployment",
    });
  if (url.pathname === "/")
    return redirect(res, `${defaults.paths.canvasBasePath}/`);
  track(session, res);
  if (isEditorPath(url.pathname)) {
    const editorCookies = (req.headers.cookie ?? "")
      .split(";")
      .filter((part) => part.trim().startsWith("openhands_editor_"))
      .join(";");
    stripClientAuth(req, sandbox.apiKey);
    req.headers.cookie = editorCookies;
    editorRequest(req, url);
    await proxy.web(req, res, { target: sandbox.editorTarget });
    return;
  }
  if (backendPath) {
    stripClientAuth(req, sandbox.apiKey);
    await proxy.web(req, res, { target: sandbox.target });
    return;
  }
  // Only HTML receives this user's key. Static assets remain shared and immutable.
  if (
    (req.headers.accept ?? "").includes("text/html") ||
    url.pathname === `${defaults.paths.canvasBasePath}/`
  ) {
    const response = await fetch(new URL(url.pathname + url.search, frontend), {
      headers: { accept: "text/html", "accept-encoding": "identity" },
    });
    if (!response.headers.get("content-type")?.includes("text/html")) {
      res.writeHead(response.status);
      return res.end(Buffer.from(await response.arrayBuffer()));
    }
    const script = `<script>window.__AGENT_CANVAS_SESSION_API_KEY__=${scriptLiteral(sandbox.apiKey)};window.__AGENT_CANVAS_VSCODE_BASE_PATH__=${scriptLiteral(defaults.paths.vscodeBasePath)};</script>`;
    const html = (await response.text()).replace(
      /<head(?:\s[^>]*)?>/i,
      (head) => head + script,
    );
    res.writeHead(response.status, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
    });
    return res.end(html);
  }
  delete req.headers.cookie;
  await proxy.web(req, res, { target: frontend });
}
const server = createServer((req, res) => {
  handler(req, res).catch((error) => {
    // Do not log callback URLs, auth codes, tokens, API keys or Docker Env arrays.
    console.error("Gateway request failed:", error.code ?? error.name);
    if (!res.headersSent) json(res, 502, { error: "Request unavailable" });
    else res.destroy();
  });
});
server.on("upgrade", (req, socket, head) => {
  (async () => {
    const url = requestUrl(req);
    const session = authenticate(req, url);
    if (
      !session ||
      req.headers.origin !== url.origin ||
      !(url.pathname.startsWith("/sockets/") || isEditorPath(url.pathname))
    ) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      return;
    }
    const sandbox = await sandboxes.ensure(session.tenantId, url.origin);
    const editorCookies = (req.headers.cookie ?? "")
      .split(";")
      .filter((part) => part.trim().startsWith("openhands_editor_"))
      .join(";");
    stripClientAuth(req, sandbox.apiKey);
    req.headers.cookie = editorCookies;
    track(session, socket);
    const editor = isEditorPath(url.pathname);
    if (editor) editorRequest(req, url);
    await proxy.ws(
      req,
      socket,
      { target: editor ? sandbox.editorTarget : sandbox.target },
      head,
    );
  })().catch(() => socket.destroy());
});
server.listen(8000, "0.0.0.0", () =>
  console.log("Casdoor gateway listening on port 8000"),
);
const sweep = setInterval(() => {
  sessions.sweep();
  transactions.sweep();
  tickets.sweep();
  for (const [token, active] of connections)
    if (!sessions.get(token)) {
      for (const connection of active) connection.destroy();
      connections.delete(token);
    }
}, 60000).unref();
for (const signal of ["SIGTERM", "SIGINT"])
  process.once(signal, () => {
    clearInterval(sweep);
    server.close();
    for (const active of connections.values())
      for (const connection of active) connection.destroy();
    setTimeout(() => process.exit(0), 2000).unref();
  });
