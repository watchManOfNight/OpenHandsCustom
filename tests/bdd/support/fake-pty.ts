import type { Page } from "@playwright/test";

/**
 * In-memory stand-in for the Agent Server PTY socket (`WS /sockets/pty`).
 *
 * The wire protocol is deliberately small (see
 * `src/api/runtime-service/pty-attachment.api.ts`):
 *   client → `{type:"create"|"input"|"resize"|"close"}`
 *   server → `{type:"created"|"exit"|"error"}` control frames plus PTY bytes.
 *
 * Faking it here keeps the BDD suite on the UI layer: no Docker, no
 * agent-server, no real shell — but the real hook, socket client and xterm
 * instance all run unchanged.
 */
export interface FakePtyOptions {
  shell?: string;
  cwd?: string;
  /** Command line (as typed, trimmed) → output lines the "shell" prints. */
  responses?: Record<string, string>;
  /** Emit an `error` control frame instead of a session. */
  failWith?: string;
}

export const FAKE_PTY_SHELL = "/bin/bash";
export const FAKE_PTY_CWD = "/workspace/project";

export async function installFakePty(
  page: Page,
  options: FakePtyOptions = {},
): Promise<void> {
  const {
    shell = FAKE_PTY_SHELL,
    cwd = FAKE_PTY_CWD,
    responses = {},
    failWith,
  } = options;

  await page.routeWebSocket(/\/sockets\/pty$/, (ws) => {
    let typed = "";

    ws.onMessage((raw) => {
      const text = typeof raw === "string" ? raw : raw.toString();
      let frame: Record<string, unknown>;
      try {
        frame = JSON.parse(text) as Record<string, unknown>;
      } catch {
        return;
      }

      if (frame.type === "create") {
        if (failWith) {
          ws.send(JSON.stringify({ type: "error", error: failWith }));
          return;
        }
        ws.send(
          JSON.stringify({
            type: "created",
            session_id: "bdd-pty",
            shell,
            cwd,
            cols: Number(frame.cols ?? 80),
            rows: Number(frame.rows ?? 24),
          }),
        );
        ws.send("$ ");
        return;
      }

      if (frame.type === "input" && typeof frame.data === "string") {
        // A real PTY echoes keystrokes back; CR arrives as \r from xterm.
        const chunk = frame.data;
        const [linePart, ...rest] = chunk.split("\r");
        typed += linePart;
        ws.send(linePart);
        if (rest.length === 0) return;

        // Enter pressed: end the echoed line, print the command result.
        ws.send("\r\n");
        const command = typed.trim();
        typed = "";
        const output = responses[command];
        if (output !== undefined) {
          ws.send(`${output}\r\n`);
        } else {
          ws.send(`bash: ${command}: command not found\r\n`);
        }
        ws.send("$ ");
      }
    });
  });
}

/**
 * Visible terminal text.
 *
 * Asserting on the page container (rather than `.xterm-rows`) keeps the step
 * stable: React StrictMode in dev can briefly leave a second, stale xterm
 * instance in the DOM, and a strict locator on `.xterm-rows` would then read
 * the wrong buffer.
 */
export function terminalSurface(page: Page) {
  return page.getByTestId("sandbox-terminal-page");
}
