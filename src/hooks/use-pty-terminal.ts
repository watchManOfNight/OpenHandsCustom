import React from "react";
import { getAgentServerClientOptions } from "#/api/agent-server-client-options";
import {
  attachPtySession,
  PtyAttachment,
  type PtySessionInfo,
} from "#/api/runtime-service/pty-attachment.api";

/**
 * Attaches one interactive terminal to an Agent Server PTY session.
 *
 * Unlike the bash command API, a PTY session is a real shell: keystrokes go in
 * as bytes, output comes back as the PTY's byte stream, and the shell keeps its
 * own state (`cd`, environment, history, tab completion). The session dies with
 * the socket, so unmounting closes the shell.
 */
export interface PtyTerminal {
  isAttached: boolean;
  /** Set when the server cannot provide a session (for example an old build). */
  error: string | null;
  session: PtySessionInfo | null;
  write: (data: string) => void;
  resize: (cols: number, rows: number) => void;
}

export interface UsePtyTerminalOptions {
  /** Called with every chunk of PTY output, escape sequences included. */
  onOutput: (chunk: string) => void;
  /** False keeps the socket closed (for example while the view is hidden). */
  enabled?: boolean;
  /** Backend identity; changing it re-attaches against the new server. */
  backendHost?: string | null;
  shell?: string | null;
  cwd?: string | null;
  cols?: number;
  rows?: number;
}

export function usePtyTerminal({
  onOutput,
  enabled = true,
  backendHost,
  shell,
  cwd,
  cols,
  rows,
}: UsePtyTerminalOptions): PtyTerminal {
  const [isAttached, setIsAttached] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [session, setSession] = React.useState<PtySessionInfo | null>(null);
  const attachment = React.useRef<PtyAttachment | null>(null);
  const outputHandler = React.useRef(onOutput);
  outputHandler.current = onOutput;

  React.useEffect(() => {
    if (!enabled) return undefined;

    const options = getAgentServerClientOptions(
      backendHost ? { host: backendHost } : {},
    );
    const attached = attachPtySession({
      host: options.host,
      apiKey: options.apiKey,
      session: { shell: shell ?? null, cwd: cwd ?? null, cols, rows },
      handlers: {
        onData: (chunk) => outputHandler.current(chunk),
        onReady: (info) => {
          setSession(info);
          setIsAttached(true);
          setError(null);
        },
        onError: (attachError) => {
          setError(attachError.message);
          setIsAttached(false);
        },
        onExit: () => setIsAttached(false),
        onClose: () => setIsAttached(false),
      },
    });
    attachment.current = attached;

    return () => {
      attachment.current = null;
      attached.close();
      setIsAttached(false);
    };
  }, [backendHost, cols, cwd, enabled, rows, shell]);

  const write = React.useCallback((data: string) => {
    attachment.current?.write(data);
  }, []);

  const resize = React.useCallback((nextCols: number, nextRows: number) => {
    attachment.current?.resize(nextCols, nextRows);
  }, []);

  return { isAttached, error, session, write, resize };
}
