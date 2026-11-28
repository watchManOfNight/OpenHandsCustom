/** Prompt drawn before a line the user types. A shell glyph, not UI copy. */
export const SHELL_PROMPT = "$ ";

const ENTER_KEY = "\r";
const TAB_KEY = "\t";
const BACKSPACE_KEY = "\u007f";
const INTERRUPT_KEY = "\u0003";
const FIRST_PRINTABLE_CHARACTER = " ";

/**
 * CSI / SS3 sequences (arrows, Home/End, function keys, bracketed paste).
 * xterm emits them as bytes; without this they would be appended to the line.
 * Built from the code point because a control character cannot appear in a
 * regular-expression literal.
 */
const ESCAPE_CHARACTER = String.fromCharCode(0x1b);
const ESCAPE_SEQUENCES = new RegExp(
  `${ESCAPE_CHARACTER}\\[[0-9;]*[A-Za-z~]|${ESCAPE_CHARACTER}O[A-Za-z]`,
  "g",
);

/** What the user has typed into the terminal's own line editor. */
export interface TerminalPromptState {
  /** The line being edited. */
  line: string;
  /** Whether a prompt is currently on screen. */
  promptVisible: boolean;
}

/**
 * Something the caller has to do because of a keystroke. `write` draws bytes,
 * `prompt` draws the prompt if none is visible, and the rest are callbacks the
 * hook routes to its input handlers.
 */
export type TerminalInputEffect =
  | { kind: "write"; text: string }
  | { kind: "prompt" }
  | { kind: "submit"; command: string }
  | { kind: "interrupt" }
  | { kind: "complete"; line: string; fragment: string };

export interface TerminalInputResult {
  state: TerminalPromptState;
  effects: TerminalInputEffect[];
}

export const emptyPromptState: TerminalPromptState = Object.freeze({
  line: "",
  promptVisible: false,
});

/** The whitespace-delimited token the caret is in, used as the Tab prefix. */
export function currentToken(line: string): string {
  const match = /\S*$/.exec(line);
  return match ? match[0] : "";
}

export function commonPrefix(values: string[]): string {
  return values.reduce((prefix, value) => {
    let index = 0;
    while (
      index < prefix.length &&
      index < value.length &&
      prefix[index] === value[index]
    ) {
      index += 1;
    }
    return prefix.slice(0, index);
  });
}

function redraw(line: string): TerminalInputEffect[] {
  return [{ kind: "write", text: `\r\u001b[K${SHELL_PROMPT}${line}` }];
}

/**
 * Applies one chunk of raw xterm data to the line editor.
 *
 * Escape sequences are dropped before anything else so an arrow key can never
 * land in the buffer. Ctrl-C is honoured even while input is suppressed,
 * because that is how the user interrupts the command that suppressed it.
 */
export function typeKeys(
  state: TerminalPromptState,
  data: string,
  { suppressed }: { suppressed: boolean },
): TerminalInputResult {
  let { line, promptVisible } = state;
  const effects: TerminalInputEffect[] = [];

  for (const character of data.replace(ESCAPE_SEQUENCES, "")) {
    if (character === INTERRUPT_KEY) {
      line = "";
      promptVisible = false;
      effects.push({ kind: "write", text: "^C\r\n" }, { kind: "interrupt" });
      if (!suppressed) effects.push({ kind: "prompt" });
      continue;
    }

    if (suppressed) continue;

    if (character === ENTER_KEY) {
      const command = line;
      line = "";
      promptVisible = false;
      effects.push({ kind: "write", text: "\r\n" });
      if (command.trim()) {
        effects.push({ kind: "submit", command });
      } else {
        effects.push({ kind: "prompt" });
      }
      continue;
    }

    if (character === BACKSPACE_KEY) {
      if (!line) continue;
      line = line.slice(0, -1);
      effects.push({ kind: "write", text: "\b \b" });
      continue;
    }

    if (character === TAB_KEY) {
      effects.push({ kind: "complete", line, fragment: currentToken(line) });
      continue;
    }

    if (character < FIRST_PRINTABLE_CHARACTER) continue;

    line += character;
    effects.push({ kind: "write", text: character });
  }

  return { state: { line, promptVisible }, effects };
}

export interface CompletionRequest {
  /** The line the completion was asked for. */
  line: string;
  /** The token the caret was in. */
  fragment: string;
  candidates: string[];
}

/**
 * Applies a Tab completion reply to the line editor.
 *
 * A directory keeps the caret inside it, a file ends the token, and several
 * matches complete the shared prefix and are listed below the line.
 */
export function applyCompletion(
  state: TerminalPromptState,
  { line, fragment, candidates }: CompletionRequest,
): TerminalInputResult {
  // Ignore a reply that arrived after the user typed something else.
  if (state.line !== line) return { state, effects: [] };

  const unique = [...new Set(candidates)].sort();
  if (unique.length === 0) return { state, effects: [] };

  const common = unique.length === 1 ? unique[0] : commonPrefix(unique);
  const effects: TerminalInputEffect[] = [];
  let nextState = state;

  if (common.length > fragment.length) {
    const replacement =
      unique.length === 1 && !common.endsWith("/") ? `${common} ` : common;
    const completed = `${line.slice(0, line.length - fragment.length)}${replacement}`;
    nextState = { line: completed, promptVisible: true };
    effects.push(...redraw(completed));
  }

  if (unique.length > 1) {
    effects.push(
      { kind: "write", text: `\r\n${unique.join("  ")}\r\n` },
      ...redraw(nextState.line),
    );
    nextState = { line: nextState.line, promptVisible: true };
  }

  return { state: nextState, effects };
}
