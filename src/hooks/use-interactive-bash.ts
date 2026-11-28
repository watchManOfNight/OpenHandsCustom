import React from "react";
import {
  InteractiveBashRunResult,
  InteractiveBashSession,
} from "#/api/bash-service/interactive-bash-session";

export interface InteractiveBashTarget {
  conversationUrl?: string | null;
  sessionApiKey?: string | null;
  conversationId?: string | null;
  /**
   * Conversation workspace the typed command runs in. Omit for a host-level
   * session, which runs in the backend's own default workspace.
   */
  workingDir?: string | null;
  /**
   * Identity only: the backend host a host-level session talks to. Switching
   * backends must rebuild the client, because the Agent Server it resolves to
   * changes even though no conversation does.
   */
  backendHost?: string | null;
}

export interface InteractiveBash {
  isRunning: boolean;
  /**
   * Run one typed command, streaming its output into `onOutput`. Resolves with
   * the exit code, or rejects when the command could not be started.
   */
  run: (
    command: string,
    onOutput: (chunk: string) => void,
  ) => Promise<InteractiveBashRunResult>;
  /** Interrupt the running command (`Ctrl-C`). No-op when idle. */
  stop: () => void;
  /** Paths matching the token being typed, for Tab completion. */
  complete: (fragment: string) => Promise<string[]>;
}

const NO_TARGET_ERROR = "The terminal is not ready on this backend";

/**
 * Owns the streaming bash session behind a terminal.
 *
 * One session per target: it is recreated when the target changes
 * (conversation switch, cloud sandbox URL or key rotation, backend switch) and
 * disposed on unmount, so a stale command id can never be stopped or polled.
 */
export function useInteractiveBash(
  target: InteractiveBashTarget,
  enabled: boolean,
): InteractiveBash {
  const {
    conversationUrl,
    sessionApiKey,
    conversationId,
    workingDir,
    backendHost,
  } = target;
  const [isRunning, setIsRunning] = React.useState(false);
  const sessionRef = React.useRef<InteractiveBashSession | null>(null);
  const runningRef = React.useRef(false);

  React.useEffect(() => {
    if (!enabled) {
      return undefined;
    }

    const session = new InteractiveBashSession({
      conversationUrl,
      sessionApiKey,
      conversationId,
      workingDir,
    });
    sessionRef.current = session;

    return () => {
      if (sessionRef.current === session) {
        sessionRef.current = null;
      }
      session.dispose();
    };
  }, [
    conversationUrl,
    sessionApiKey,
    conversationId,
    workingDir,
    backendHost,
    enabled,
  ]);

  const run = React.useCallback(
    async (command: string, onOutput: (chunk: string) => void) => {
      const session = sessionRef.current;
      if (!enabled || !session) {
        throw new Error(NO_TARGET_ERROR);
      }
      runningRef.current = true;
      setIsRunning(true);
      try {
        return await session.run(command, onOutput);
      } finally {
        runningRef.current = false;
        setIsRunning(false);
      }
    },
    [enabled],
  );

  const stop = React.useCallback(() => {
    if (!runningRef.current) return;
    void sessionRef.current?.stop();
  }, []);

  const complete = React.useCallback(
    async (fragment: string) => {
      const session = sessionRef.current;
      if (!enabled || !session) return [];
      return session.complete(fragment);
    },
    [enabled],
  );

  return { isRunning, run, stop, complete };
}
