import { act, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AgentState } from "#/types/agent-state";
import { useAgentState } from "#/hooks/use-agent-state";
import { useEventStore } from "#/stores/use-event-store";
import { createOtherActionEvent, renderWithProviders } from "test-utils";
import { useTerminalSessionStore } from "#/stores/terminal-session-store";
import Terminal from "#/components/features/terminal/terminal";

vi.mock("#/hooks/use-agent-state");

vi.mock("#/hooks/query/use-active-conversation", () => ({
  useActiveConversation: () => ({
    data: {
      id: "test-conversation-id",
      conversation_url: null,
      session_api_key: null,
      workspace: { working_dir: "/workspace/project" },
    },
    isFetched: true,
  }),
}));

const session = vi.hoisted(() => ({
  run: vi.fn(),
  stop: vi.fn(async () => {}),
  dispose: vi.fn(),
}));

vi.mock("#/api/bash-service/interactive-bash-session", () => ({
  InteractiveBashSession: class {
    run = session.run;

    stop = session.stop;

    dispose = session.dispose;
  },
}));

const mockTerminal = vi.hoisted(() => {
  const state: { dataHandler: ((data: string) => void) | null } = {
    dataHandler: null,
  };
  return {
    state,
    open: vi.fn(),
    write: vi.fn(),
    writeln: vi.fn(),
    dispose: vi.fn(),
    reset: vi.fn(),
    loadAddon: vi.fn(),
    focus: vi.fn(),
    onData: vi.fn((handler: (data: string) => void) => {
      state.dataHandler = handler;
      return { dispose: vi.fn() };
    }),
    onResize: vi.fn(() => ({ dispose: vi.fn() })),
    element: document.createElement("div"),
  };
});

vi.mock("@xterm/xterm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@xterm/xterm")>()),
  Terminal: class {
    open = mockTerminal.open;

    write = mockTerminal.write;

    writeln = mockTerminal.writeln;

    dispose = mockTerminal.dispose;

    reset = mockTerminal.reset;

    loadAddon = mockTerminal.loadAddon;

    focus = mockTerminal.focus;

    onData = mockTerminal.onData;

    onResize = mockTerminal.onResize;

    element = mockTerminal.element;

    options = {};
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit = vi.fn();
  },
}));

const CONVERSATION_ID = "test-conversation-id";

function writtenText(): string {
  return mockTerminal.write.mock.calls.map(([text]) => String(text)).join("");
}

function sessionEntries() {
  return useTerminalSessionStore.getState().sessions[CONVERSATION_ID] ?? [];
}

function type(data: string) {
  act(() => {
    mockTerminal.state.dataHandler?.(data);
  });
}

describe("Terminal interactive input", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockTerminal.state.dataHandler = null;
    useTerminalSessionStore.setState({ sessions: {} });
    useEventStore.getState().clearEvents();
    vi.mocked(useAgentState).mockReturnValue({
      curAgentState: AgentState.RUNNING,
    });
    session.run.mockResolvedValue({ exitCode: 0, interrupted: false });
    global.ResizeObserver = vi.fn(function MockResizeObserver() {
      return { observe: vi.fn(), disconnect: vi.fn() };
    }) as unknown as typeof ResizeObserver;
  });

  it("echoes typed characters, draws a prompt and runs the line on Enter", () => {
    // Arrange
    renderWithProviders(<Terminal />);

    // Act
    type("echo hi");
    type("\r");

    // Assert
    expect(writtenText()).toContain("$ echo hi");
    expect(session.run).toHaveBeenCalledWith("echo hi", expect.any(Function));
  });

  it("erases the last character on backspace", () => {
    // Arrange
    renderWithProviders(<Terminal />);

    // Act — two typed characters, then one backspace per character plus one
    // extra that has nothing left to erase.
    type("ls\u007f\u007f\u007f");
    type("\r");

    // Assert
    expect(writtenText().split("\b \b")).toHaveLength(3);
    expect(session.run).not.toHaveBeenCalled();
  });

  it("ignores arrow keys and other escape sequences", () => {
    // Arrange
    renderWithProviders(<Terminal />);

    // Act
    type("\u001b[A\u001b[B\u001b[3~ls\r");

    // Assert
    expect(session.run).toHaveBeenCalledWith("ls", expect.any(Function));
  });

  it("streams command output into the terminal and the transcript", async () => {
    // Arrange
    session.run.mockImplementation(
      async (
        _command: string,
        onOutput: (chunk: string) => void,
      ): Promise<{ exitCode: number; interrupted: boolean }> => {
        onOutput("hi\n");
        return { exitCode: 0, interrupted: false };
      },
    );
    renderWithProviders(<Terminal />);

    // Act
    type("echo hi\r");

    // Assert — the prompt must wait for the output, not precede it.
    expect(writtenText().endsWith("$ ")).toBe(false);
    await waitFor(() => {
      expect(sessionEntries()).toHaveLength(2);
    });
    expect(writtenText()).toContain("hi\r\n");
    const [input, output] = sessionEntries();
    expect(input).toMatchObject({ type: "input", content: "echo hi" });
    expect(output).toMatchObject({ type: "output", content: "hi\n" });
  });

  it("reports a non-zero exit status", async () => {
    // Arrange
    session.run.mockResolvedValue({ exitCode: 2, interrupted: false });
    renderWithProviders(<Terminal />);

    // Act
    type("false\r");

    // Assert
    await waitFor(() => {
      expect(writtenText()).toContain("TERMINAL$EXIT_STATUS");
    });
  });

  it("interrupts the running command on Ctrl-C", async () => {
    // Arrange
    session.run.mockImplementation(() => new Promise(() => {}));
    renderWithProviders(<Terminal />);
    type("sleep 100\r");

    // Act
    type("\u0003");

    // Assert
    expect(session.stop).toHaveBeenCalledTimes(1);
  });

  it("ignores typing while a command is still running", async () => {
    // Arrange
    session.run.mockImplementation(() => new Promise(() => {}));
    renderWithProviders(<Terminal />);
    type("sleep 100\r");
    await waitFor(() => {
      expect(session.run).toHaveBeenCalledTimes(1);
    });

    // Act
    type("rm -rf /tmp/x\r");

    // Assert
    expect(session.run).toHaveBeenCalledTimes(1);
  });

  it("shows an error message when the command cannot be started", async () => {
    // Arrange
    session.run.mockRejectedValue(new Error("sandbox is paused"));
    renderWithProviders(<Terminal />);

    // Act
    type("ls\r");

    // Assert
    await waitFor(() => {
      expect(writtenText()).toContain("TERMINAL$COMMAND_ERROR");
    });
    expect(sessionEntries()).toHaveLength(2);
    expect(screen.queryByText("TERMINAL$NO_OUTPUT")).not.toBeInTheDocument();
  });

  it("redraws streamed output when the agent history rebuilds mid-command", async () => {
    // Arrange
    let finishCommand = () => {};
    session.run.mockImplementation(
      (
        _command: string,
        onOutput: (chunk: string) => void,
      ): Promise<{ exitCode: number; interrupted: boolean }> =>
        new Promise((resolve) => {
          finishCommand = () => {
            onOutput("streamed\n");
            resolve({ exitCode: 0, interrupted: false });
          };
        }),
    );
    renderWithProviders(<Terminal />);
    type("npm test\r");

    // Act — a new agent command rebuilds the terminal from its sources, so the
    // output streamed so far has to come back from the transcript.
    act(() => {
      useEventStore.getState().addEvents([createOtherActionEvent("agent-run")]);
    });
    mockTerminal.writeln.mockClear();
    await act(async () => {
      finishCommand();
    });

    // Assert
    await waitFor(() => {
      expect(mockTerminal.writeln).toHaveBeenCalledWith("streamed");
    });
  });
});
