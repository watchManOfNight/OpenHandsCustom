import { describe, expect, it } from "vitest";
import {
  applyCompletion,
  commonPrefix,
  currentToken,
  typeKeys,
  emptyPromptState,
  type TerminalPromptState,
} from "#/utils/terminal-input";

const PROMPT = "$ ";

function typed(state: TerminalPromptState, data: string, suppressed = false) {
  return typeKeys(state, data, { suppressed });
}

function textOf(effects: { kind: string; text?: string }[]): string {
  return effects
    .filter((effect) => effect.kind === "write")
    .map((effect) => effect.text)
    .join("");
}

describe("currentToken", () => {
  it("returns the token the caret sits in", () => {
    expect(currentToken("ls -la")).toBe("-la");
    expect(currentToken("cat src/ho")).toBe("src/ho");
  });

  it("returns an empty token after a space", () => {
    expect(currentToken("ls ")).toBe("");
    expect(currentToken("")).toBe("");
  });
});

describe("commonPrefix", () => {
  it("returns the shared head of the values", () => {
    expect(commonPrefix(["src/app.ts", "src/api.ts"])).toBe("src/ap");
  });

  it("returns the value itself when there is one", () => {
    expect(commonPrefix(["only"])).toBe("only");
  });

  it("returns an empty string when nothing is shared", () => {
    expect(commonPrefix(["abc", "xyz"])).toBe("");
  });
});

describe("typeKeys", () => {
  it("echoes printable characters and keeps them in the line", () => {
    const result = typed(emptyPromptState, "echo hi");

    expect(textOf(result.effects)).toBe("echo hi");
    expect(result.state.line).toBe("echo hi");
  });

  it("ignores CSI and SS3 escape sequences", () => {
    const result = typed(emptyPromptState, "\u001b[A\u001b[3~\u001bOPa");

    expect(result.state.line).toBe("a");
    expect(textOf(result.effects)).toBe("a");
  });

  it("erases the last character on backspace", () => {
    const start = { line: "ls", promptVisible: true };

    const result = typed(start, "\u007f");

    expect(result.state.line).toBe("l");
    expect(textOf(result.effects)).toBe("\b \b");
  });

  it("does nothing on backspace with an empty line", () => {
    const result = typed(emptyPromptState, "\u007f");

    expect(result.state.line).toBe("");
    expect(result.effects).toEqual([]);
  });

  it("submits a non-blank line and resets the buffer on Enter", () => {
    const result = typed({ line: "echo hi", promptVisible: true }, "\r");

    expect(result.state).toEqual({ line: "", promptVisible: false });
    expect(result.effects).toEqual([
      { kind: "write", text: "\r\n" },
      { kind: "submit", command: "echo hi" },
    ]);
  });

  it("draws an empty prompt instead of submitting a blank line", () => {
    const result = typed({ line: "   ", promptVisible: true }, "\r");

    expect(result.effects).toEqual([
      { kind: "write", text: "\r\n" },
      { kind: "prompt" },
    ]);
  });

  it("clears the line and interrupts on Ctrl-C", () => {
    const result = typed({ line: "sleep 100", promptVisible: true }, "\u0003");

    expect(result.state).toEqual({ line: "", promptVisible: false });
    expect(result.effects).toEqual([
      { kind: "write", text: "^C\r\n" },
      { kind: "interrupt" },
      { kind: "prompt" },
    ]);
  });

  it("still interrupts on Ctrl-C while input is suppressed, but draws no prompt", () => {
    const result = typed(
      { line: "", promptVisible: false },
      "\u0003",
      true,
    );

    expect(result.effects).toEqual([
      { kind: "write", text: "^C\r\n" },
      { kind: "interrupt" },
    ]);
  });

  it("ignores typing while input is suppressed", () => {
    const result = typed({ line: "", promptVisible: false }, "rm -rf /", true);

    expect(result.state.line).toBe("");
    expect(result.effects).toEqual([]);
  });

  it("asks for completion of the current token on Tab", () => {
    const result = typed({ line: "cat src/ho", promptVisible: true }, "\t");

    expect(result.effects).toEqual([
      { kind: "complete", line: "cat src/ho", fragment: "src/ho" },
    ]);
  });

  it("keeps the line across several keystrokes", () => {
    const first = typed(emptyPromptState, "lss\u007f");
    const second = typed(first.state, " -l");

    expect(second.state.line).toBe("ls -l");
  });
});

describe("applyCompletion", () => {
  it("completes a single file and leaves a trailing space", () => {
    const result = applyCompletion(
      { line: "cat READ", promptVisible: true },
      { line: "cat READ", fragment: "READ", candidates: ["README.md"] },
    );

    expect(result.state).toEqual({ line: "cat README.md ", promptVisible: true });
    expect(textOf(result.effects)).toBe(`\r\u001b[K${PROMPT}cat README.md `);
  });

  it("keeps the caret inside a completed directory", () => {
    const result = applyCompletion(
      { line: "ls sr", promptVisible: true },
      { line: "ls sr", fragment: "sr", candidates: ["src/"] },
    );

    expect(result.state.line).toBe("ls src/");
  });

  it("completes the shared prefix and lists several candidates", () => {
    const result = applyCompletion(
      { line: "cat s", promptVisible: false },
      { line: "cat s", fragment: "s", candidates: ["src/a.ts", "src/b.ts"] },
    );

    expect(result.state.line).toBe("cat src/");
    expect(result.effects).toEqual([
      { kind: "write", text: `\r\u001b[K${PROMPT}cat src/` },
      { kind: "write", text: "\r\nsrc/a.ts  src/b.ts\r\n" },
      { kind: "write", text: `\r\u001b[K${PROMPT}cat src/` },
    ]);
  });

  it("deduplicates and sorts candidates before listing", () => {
    const result = applyCompletion(emptyPromptState, {
      line: "",
      fragment: "",
      candidates: ["b", "a", "b"],
    });

    expect(result.effects).toContainEqual({
      kind: "write",
      text: "\r\na  b\r\n",
    });
  });

  it("ignores a reply for a line the user has already changed", () => {
    const result = applyCompletion(
      { line: "cat src/new", promptVisible: true },
      { line: "cat src/", fragment: "src/", candidates: ["src/api.ts"] },
    );

    expect(result.state.line).toBe("cat src/new");
    expect(result.effects).toEqual([]);
  });

  it("does nothing when no candidate matches", () => {
    const result = applyCompletion(
      { line: "cat zz", promptVisible: true },
      { line: "cat zz", fragment: "zz", candidates: [] },
    );

    expect(result.state.line).toBe("cat zz");
    expect(result.effects).toEqual([]);
  });
});
