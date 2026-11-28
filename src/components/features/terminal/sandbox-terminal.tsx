import React from "react";
import { useTranslation } from "react-i18next";
import "@xterm/xterm/css/xterm.css";
import { useActiveBackend } from "#/contexts/active-backend-context";
import { usePtyTerminal } from "#/hooks/use-pty-terminal";
import { useTerminal } from "#/hooks/use-terminal";
import { I18nKey } from "#/i18n/declaration";

export const SANDBOX_TERMINAL_PAGE_TEST_ID = "sandbox-terminal-page";
export const SANDBOX_TERMINAL_UNAVAILABLE_TEST_ID =
  "sandbox-terminal-unavailable";

/**
 * Full-page shell attached to the active backend's sandbox.
 *
 * This is a real PTY attachment (`WS /sockets/pty`): the shell keeps its own
 * state, so `cd`, exports, history and Tab completion behave as they do in a
 * local terminal, and full-screen programs work. Servers without the endpoint
 * show that plainly instead of pretending to be a shell.
 */
export function SandboxTerminal() {
  const { t } = useTranslation("openhands");
  const { backend } = useActiveBackend();
  const writeRef = React.useRef<(chunk: string) => void>(() => {});

  const pty = usePtyTerminal({
    // No cwd: the Agent Server opens the shell in its own workspace root, which
    // on the sandbox image is the mounted project directory.
    backendHost: backend.host,
    onOutput: (chunk) => writeRef.current(chunk),
  });

  const { ref, write, focus } = useTerminal({
    includeAgentHistory: false,
    interactive: true,
    rawInput: {
      onData: (data) => pty.write(data),
      onResize: (cols, rows) => pty.resize(cols, rows),
    },
  });
  writeRef.current = write;

  return (
    <div
      data-testid={SANDBOX_TERMINAL_PAGE_TEST_ID}
      className="flex h-full min-h-0 flex-col gap-3 p-4 lg:p-6"
    >
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h1 className="text-xl font-medium text-foreground">
          {t(I18nKey.COMMON$TERMINAL)}
        </h1>
        <p className="text-xs text-tertiary-light">
          {pty.session
            ? `${pty.session.shell} · ${pty.session.cwd}`
            : t(I18nKey.TERMINAL$SANDBOX_SUBTITLE)}
        </p>
      </header>
      <div
        className="relative min-h-0 flex-1 overflow-hidden rounded-xl border border-border bg-surface"
        onClick={focus}
      >
        <div ref={ref} className="h-full w-full p-3" />
        {pty.error ? (
          <div
            data-testid={SANDBOX_TERMINAL_UNAVAILABLE_TEST_ID}
            className="absolute inset-0 flex items-center justify-center bg-surface px-6 text-center text-sm text-tertiary-light"
          >
            {t(I18nKey.TERMINAL$PTY_UNAVAILABLE)}
          </div>
        ) : null}
      </div>
    </div>
  );
}
