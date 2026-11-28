import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import React from "react";
import { useColorTheme } from "#/hooks/use-color-theme";
import { getTerminalTheme } from "#/themes/terminal-themes";
import { useEventStore } from "#/stores/use-event-store";
import type { TerminalSessionEntry } from "#/stores/terminal-session-store";
import { Command, getTerminalCommands } from "#/utils/terminal-commands";
import { parseTerminalOutput } from "#/utils/parse-terminal-output";
import {
  applyCompletion,
  emptyPromptState,
  SHELL_PROMPT,
  typeKeys,
  type TerminalInputEffect,
  type TerminalPromptState,
} from "#/utils/terminal-input";

/*
  NOTE: Tests for this hook are indirectly covered by the tests for the XTermTerminal component.
  The reason for this is that the hook exposes a ref that requires a DOM element to be rendered.
  The line editor itself lives in `#/utils/terminal-input` and is tested directly.
*/

/** Callbacks that turn the read-only terminal into a shell the user can type in. */
export interface TerminalInputHandlers {
  submit: (command: string) => void;
  interrupt: () => void;
  /**
   * Tab completion for the token being typed. There is no interactive shell
   * behind this terminal, so candidates come from the caller (a remote glob).
   */
  complete?: (fragment: string) => Promise<string[]>;
}

/** Raw key stream for an attached shell, plus the cell size to mirror. */
export interface TerminalRawInput {
  onData: (data: string) => void;
  onResize?: (cols: number, rows: number) => void;
}

export interface UseTerminalOptions {
  /** Extra transcript lines appended after the agent's bash history. */
  sessionEntries?: TerminalSessionEntry[];
  /**
   * Replay the agent's bash history from the event store. Off for a terminal
   * that is not scoped to a conversation (the sandbox terminal page).
   */
  includeAgentHistory?: boolean;
  /**
   * Open stdin. This is decided once per mount, so a terminal that may accept
   * input later (a runtime that is still starting) can be created up front;
   * whether typed characters do anything is controlled by `input`.
   */
  interactive?: boolean;
  /** Enables stdin. Absent leaves the terminal read-only. */
  input?: TerminalInputHandlers;
  /**
   * Attached-shell mode: every keystroke is forwarded verbatim to
   * `onData`, the terminal draws no prompt and does no local editing, and
   * output is written byte-for-byte (a PTY already sends CRLF).
   */
  rawInput?: TerminalRawInput;
  /** While true a typed line is ignored and no prompt is drawn. */
  inputSuppressed?: boolean;
}

type TranscriptEntry = {
  id?: string;
  content: string;
  type: "input" | "output";
};

type ColorTheme = Parameters<typeof getTerminalTheme>[0];

const renderCommand = (
  command: Command,
  terminal: Terminal,
  isUserInput: boolean = false,
) => {
  const { content, type } = command;

  // Skip rendering user input commands that come from the event stream
  // as they've already been displayed in the terminal as the user typed
  if (type === "input" && isUserInput) {
    return;
  }

  const trimmedContent = (content || "").replaceAll("\n", "\r\n").trim();
  // Only write if there's actual content to avoid empty newlines
  if (trimmedContent) {
    terminal.writeln(parseTerminalOutput(trimmedContent));
  }
};

/**
 * Check if the terminal is ready for fit operations.
 * This prevents the "Cannot read properties of undefined (reading 'dimensions')" error
 * that occurs when fit() is called on a terminal that is hidden, disposed, or not fully initialized.
 */
const canFitTerminal = (
  terminalInstance: Terminal | null,
  fitAddonInstance: FitAddon | null,
  containerElement: HTMLDivElement | null,
): boolean => {
  // Check terminal and fitAddon exist
  if (!terminalInstance || !fitAddonInstance) {
    return false;
  }

  // Check container element exists
  if (!containerElement) {
    return false;
  }

  // Check element is visible (not display: none)
  // When display is none, offsetParent is null (except for fixed/body elements)
  const computedStyle = window.getComputedStyle(containerElement);
  if (computedStyle.display === "none") {
    return false;
  }

  // Check element has dimensions
  const { clientWidth, clientHeight } = containerElement;
  if (clientWidth === 0 || clientHeight === 0) {
    return false;
  }

  // Check terminal has been opened (element property is set after open())
  if (!terminalInstance.element) {
    return false;
  }

  return true;
};

function resolveTerminalForeground(host: HTMLElement): string {
  const probe = host.ownerDocument.createElement("span");
  probe.style.color = "var(--oh-surface-foreground)";
  probe.style.position = "absolute";
  probe.style.visibility = "hidden";
  probe.style.pointerEvents = "none";
  host.appendChild(probe);
  const fromVar = getComputedStyle(probe).color;
  probe.remove();
  if (fromVar && fromVar !== "rgba(0, 0, 0, 0)") {
    return fromVar;
  }
  return getComputedStyle(host).color;
}

/** `\n` alone does not return the xterm cursor to column 0. */
function toTerminalNewlines(text: string): string {
  return text.replace(/\r?\n/g, "\r\n");
}

/** Hides the cursor, for a terminal that never accepts typing. */
function hideCursor(terminal: Terminal) {
  terminal.write("\x1b[?25l");
}

function createTerminalInstance(
  host: HTMLDivElement,
  colorTheme: ColorTheme,
  opensStdin: boolean,
): Terminal {
  return new Terminal({
    fontFamily: "Menlo, Monaco, 'Courier New', monospace",
    fontSize: 14,
    scrollback: 10000,
    scrollSensitivity: 1,
    fastScrollSensitivity: 5,
    disableStdin: !opensStdin,
    // Canvas fillStyle does not resolve CSS variables; use transparency so
    // the host / panel background shows through (`allowTransparency` required).
    allowTransparency: true,
    theme: getTerminalTheme(colorTheme, resolveTerminalForeground(host)),
  });
}

function fitTerminal(
  terminalInstance: Terminal | null,
  fitAddonInstance: FitAddon | null,
  containerElement: HTMLDivElement | null,
) {
  if (canFitTerminal(terminalInstance, fitAddonInstance, containerElement)) {
    fitAddonInstance!.fit();
  }
}

/** Mounts the terminal into its host: addon, open, focus, first fit, size report. */
function mountTerminal(
  terminalInstance: Terminal,
  fitAddonInstance: FitAddon,
  host: HTMLDivElement,
  acceptsInput: boolean,
  reportSize?: (cols: number, rows: number) => void,
) {
  terminalInstance.loadAddon(fitAddonInstance);
  terminalInstance.open(host);
  if (acceptsInput) {
    terminalInstance.focus();
  } else {
    hideCursor(terminalInstance);
  }
  fitTerminal(terminalInstance, fitAddonInstance, host);
  if (terminalInstance.cols && terminalInstance.rows) {
    reportSize?.(terminalInstance.cols, terminalInstance.rows);
  }
}

/**
 * Which transcript entries still have to be drawn, and whether the terminal has
 * to be rebuilt first. History pages and conversation switches replace the
 * visible prefix; anything else is an append.
 */
function planReplay(
  previous: TranscriptEntry[],
  entries: TranscriptEntry[],
  locallyDrawn: Set<string>,
): { reset: boolean; draw: TranscriptEntry[] } {
  const isAppend = previous.every(
    (entry, index) =>
      entries[index]?.type === entry.type &&
      entries[index]?.content === entry.content,
  );
  if (!isAppend) {
    // Nothing that was drawn survives the reset, so every source entry has to
    // be replayed, including lines this mount echoed while they were typed.
    return { reset: true, draw: entries };
  }
  return {
    reset: false,
    draw: entries
      .slice(previous.length)
      .filter((entry) => !(entry.id && locallyDrawn.has(entry.id))),
  };
}

function drawEntries(terminal: Terminal, draw: TranscriptEntry[]) {
  for (const entry of draw) {
    if (entry.type === "input") terminal.write(SHELL_PROMPT);
    renderCommand(entry, terminal);
  }
}

export const useTerminal = ({
  sessionEntries,
  includeAgentHistory = true,
  interactive = false,
  input,
  rawInput,
  inputSuppressed = false,
}: UseTerminalOptions = {}) => {
  const colorTheme = useColorTheme();
  const events = useEventStore((state) => state.events);
  const commands = React.useMemo(
    () => (includeAgentHistory ? getTerminalCommands(events) : []),
    [events, includeAgentHistory],
  );
  const terminal = React.useRef<Terminal | null>(null);
  const fitAddon = React.useRef<FitAddon | null>(null);
  const ref = React.useRef<HTMLDivElement>(null);
  const renderedEntries = React.useRef<TranscriptEntry[]>([]);
  const isDisposed = React.useRef(false);
  const inputHandlers = React.useRef<TerminalInputHandlers | undefined>(input);
  const rawHandlers = React.useRef<TerminalRawInput | undefined>(rawInput);
  const acceptsInput = React.useRef(interactive);
  const suppressed = React.useRef(inputSuppressed);
  const prompt = React.useRef<TerminalPromptState>(emptyPromptState);
  /** Guards against a slow completion reply landing on a newer line. */
  const completionRequest = React.useRef(0);
  /** Entries this mount already drew while the user typed or streamed them. */
  const locallyDrawn = React.useRef<Set<string>>(new Set());
  /**
   * Bumped whenever the terminal is cleared and rebuilt from its sources. A
   * caller that streamed output live compares this around the command to know
   * whether its own rendering survived.
   */
  const renderGeneration = React.useRef(0);

  inputHandlers.current = input;
  rawHandlers.current = rawInput;
  acceptsInput.current = interactive;
  suppressed.current = inputSuppressed;
  const hasHandlers = Boolean(input);

  const entries = React.useMemo<TranscriptEntry[]>(() => {
    const history: TranscriptEntry[] = commands.map((command) => ({
      content: command.content,
      type: command.type,
    }));
    if (!sessionEntries?.length) return history;
    return [
      ...history,
      ...sessionEntries.map((entry) => ({
        id: entry.id,
        content: entry.content,
        type: entry.type,
      })),
    ];
  }, [commands, sessionEntries]);

  const writePrompt = React.useCallback(() => {
    if (rawHandlers.current) return;
    if (prompt.current.promptVisible || !inputHandlers.current) return;
    terminal.current?.write(SHELL_PROMPT);
    prompt.current = { line: prompt.current.line, promptVisible: true };
  }, []);

  const write = React.useCallback((text: string) => {
    if (!text) return;
    // A PTY already emits CRLF and its own escapes; translating would double
    // the carriage returns and corrupt full-screen programs.
    terminal.current?.write(
      rawHandlers.current ? text : toTerminalNewlines(text),
    );
    prompt.current = { line: prompt.current.line, promptVisible: false };
  }, []);

  const applyEffects = React.useCallback(
    (effects: TerminalInputEffect[]) => {
      const instance = terminal.current;
      const handlers = inputHandlers.current;
      if (!instance || !handlers) return;

      for (const effect of effects) {
        switch (effect.kind) {
          case "write":
            instance.write(effect.text);
            break;
          case "prompt":
            writePrompt();
            break;
          case "submit":
            handlers.submit(effect.command);
            break;
          case "interrupt":
            handlers.interrupt();
            break;
          case "complete": {
            const request = (completionRequest.current += 1);
            const { line, fragment } = effect;
            void handlers.complete?.(fragment).then((candidates) => {
              if (request !== completionRequest.current) return;
              const result = applyCompletion(prompt.current, {
                line,
                fragment,
                candidates: candidates ?? [],
              });
              prompt.current = result.state;
              applyEffects(result.effects);
            });
            break;
          }
        }
      }
    },
    [writePrompt],
  );

  const onData = React.useCallback(
    (data: string) => {
      const raw = rawHandlers.current;
      if (raw) {
        // No escape filtering and no line buffer: the shell owns interpretation.
        raw.onData(data);
        return;
      }
      if (!inputHandlers.current || !terminal.current) return;

      const result = typeKeys(prompt.current, data, {
        suppressed: suppressed.current,
      });
      prompt.current = result.state;
      applyEffects(result.effects);
    },
    [applyEffects],
  );

  const fitTerminalSafely = React.useCallback(() => {
    if (isDisposed.current) {
      return;
    }
    fitTerminal(terminal.current, fitAddon.current, ref.current);
  }, []);

  // Initialize terminal and handle cleanup
  React.useEffect(() => {
    isDisposed.current = false;
    const host = ref.current;
    if (!host) {
      return undefined;
    }

    terminal.current = createTerminalInstance(
      host,
      colorTheme,
      acceptsInput.current || Boolean(rawHandlers.current),
    );
    fitAddon.current = new FitAddon();
    const dataSubscription = terminal.current.onData(onData);
    const resizeSubscription = terminal.current.onResize(({ cols, rows }) => {
      rawHandlers.current?.onResize?.(cols, rows);
    });

    mountTerminal(
      terminal.current,
      fitAddon.current,
      host,
      acceptsInput.current,
      (cols, rows) => rawHandlers.current?.onResize?.(cols, rows),
    );

    return () => {
      isDisposed.current = true;
      dataSubscription.dispose();
      resizeSubscription.dispose();
      terminal.current?.dispose();
      renderedEntries.current = [];
      locallyDrawn.current = new Set();
      prompt.current = emptyPromptState;
    };
    // The terminal instance is created once per mount; later option changes
    // (theme, handlers, suppression) are applied by their own effects.
  }, []);

  React.useEffect(() => {
    const host = ref.current;
    if (!terminal.current?.options || !host) return;
    terminal.current.options.theme = getTerminalTheme(
      colorTheme,
      resolveTerminalForeground(host),
    );
  }, [colorTheme]);

  React.useEffect(() => {
    const instance = terminal.current;
    if (!instance) return;
    const { reset, draw } = planReplay(
      renderedEntries.current,
      entries,
      locallyDrawn.current,
    );
    // Older history pages and conversation switches replace the visible prefix.
    if (reset) {
      instance.reset();
      if (!acceptsInput.current) hideCursor(instance);
      prompt.current = { line: prompt.current.line, promptVisible: false };
      renderGeneration.current += 1;
      locallyDrawn.current = new Set();
    }
    drawEntries(instance, draw);
    renderedEntries.current = entries;
    if (inputHandlers.current && !suppressed.current) {
      writePrompt();
    }
  }, [entries, inputSuppressed, hasHandlers, writePrompt]);

  // Only draw a prompt once a running command has finished and its output is
  // visible; the effect above covers the cases where that also adds entries.
  React.useEffect(() => {
    if (!inputSuppressed) writePrompt();
  }, [inputSuppressed, hasHandlers, writePrompt]);

  React.useEffect(() => {
    let resizeObserver: ResizeObserver | null = null;

    resizeObserver = new ResizeObserver(() => {
      // Use requestAnimationFrame to debounce resize events and ensure DOM is ready
      requestAnimationFrame(() => {
        fitTerminalSafely();
      });
    });

    if (ref.current) {
      resizeObserver.observe(ref.current);
    }

    return () => {
      resizeObserver?.disconnect();
    };
  }, [fitTerminalSafely]);

  const skipEntry = React.useCallback((entryId: string) => {
    locallyDrawn.current.add(entryId);
  }, []);

  const focus = React.useCallback(() => {
    terminal.current?.focus();
  }, []);

  const getRenderGeneration = React.useCallback(
    () => renderGeneration.current,
    [],
  );

  return {
    ref,
    hasOutput: entries.length > 0,
    write,
    writePrompt,
    skipEntry,
    focus,
    getRenderGeneration,
  };
};
