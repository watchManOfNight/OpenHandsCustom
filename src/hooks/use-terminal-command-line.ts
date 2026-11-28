import type { TFunction } from "i18next";
import React from "react";
import type { InteractiveBashRunResult } from "#/api/bash-service/interactive-bash-session";
import { I18nKey } from "#/i18n/declaration";
import {
  createTerminalSessionEntry,
  useTerminalSessionStore,
} from "#/stores/terminal-session-store";

/** Keeps one scope's replayed output from growing without bound. */
const MAX_STORED_OUTPUT_CHARS = 20_000;

export interface TerminalCommandLineBridge {
  /** Appends raw command output to the visible terminal. */
  write: (text: string) => void;
  /** Marks an entry this mount already drew, so replay skips it. */
  skipEntry: (entryId: string) => void;
  /** Bumped whenever the terminal is rebuilt from its sources. */
  getRenderGeneration: () => number;
}

export interface TerminalCommandLineOptions extends TerminalCommandLineBridge {
  /** Transcript key: a conversation id, or a sandbox scope on the page. */
  scopeId: string | null;
  run: (
    command: string,
    onOutput: (chunk: string) => void,
  ) => Promise<InteractiveBashRunResult>;
  translate: TFunction;
}

/**
 * Exit status line for a command that finished. A zero exit prints nothing, so
 * the prompt lands directly under the output like a real shell.
 */
function exitStatusLine(
  translate: TerminalCommandLineOptions["translate"],
  exitCode: number | null,
  interrupted: boolean,
): string {
  if (interrupted || exitCode === null || exitCode === 0) return "";
  return `\n${translate(I18nKey.TERMINAL$EXIT_STATUS, { code: exitCode })}\n`;
}

/**
 * Turns a submitted line into a streamed bash command, echoing its output into
 * the terminal and recording it in the session transcript for replay.
 *
 * Shared by the conversation terminal tab and the sandbox terminal page: they
 * differ only in which target they run against and which transcript they fill.
 */
export function useTerminalCommandLine({
  scopeId,
  run,
  write,
  skipEntry,
  getRenderGeneration,
  translate,
}: TerminalCommandLineOptions): (command: string) => void {
  return React.useCallback(
    (command: string) => {
      if (!scopeId) return;
      const appendEntry = useTerminalSessionStore.getState().appendEntry;

      const inputEntry = createTerminalSessionEntry("input", command);
      // The typed line is already on screen; the store copy is for replay.
      skipEntry(inputEntry.id);
      appendEntry(scopeId, inputEntry);

      const chunks: string[] = [];
      let storedLength = 0;
      const renderGeneration = getRenderGeneration();
      const collect = (chunk: string) => {
        if (storedLength < MAX_STORED_OUTPUT_CHARS) {
          chunks.push(chunk);
          storedLength += chunk.length;
        }
        write(chunk);
      };
      const storedOutput = () =>
        chunks.join("").slice(0, MAX_STORED_OUTPUT_CHARS);
      const storeOutput = (content: string) => {
        const entry = createTerminalSessionEntry("output", content);
        // If the terminal was rebuilt while the command ran, its history no
        // longer shows the streamed output, so let the replay draw it again.
        if (getRenderGeneration() === renderGeneration) {
          skipEntry(entry.id);
        }
        appendEntry(scopeId, entry);
      };

      void run(command, collect)
        .then((result) => {
          const status = exitStatusLine(
            translate,
            result.exitCode,
            result.interrupted,
          );
          if (status) write(status);
          storeOutput(`${storedOutput()}${status}`);
        })
        .catch((error: unknown) => {
          const message = `${translate(I18nKey.TERMINAL$COMMAND_ERROR, {
            error: error instanceof Error ? error.message : String(error),
          })}\n`;
          write(message);
          storeOutput(`${storedOutput()}${message}`);
        });
    },
    [getRenderGeneration, run, scopeId, skipEntry, translate, write],
  );
}
