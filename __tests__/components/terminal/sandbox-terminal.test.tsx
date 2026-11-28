import { act, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "test-utils";
import {
  SandboxTerminal,
  SANDBOX_TERMINAL_UNAVAILABLE_TEST_ID,
} from "#/components/features/terminal/sandbox-terminal";

const backend = vi.hoisted(() => ({
  id: "default-local",
  host: "http://local.test",
}));

vi.mock("#/contexts/active-backend-context", () => ({
  useActiveBackend: () => ({
    backend: { ...backend, name: "Local", kind: "local" },
    orgId: null,
  }),
}));

const attachment = vi.hoisted(() => ({
  write: vi.fn(),
  resize: vi.fn(),
  close: vi.fn(),
}));

const attachMock = vi.hoisted(() => ({
  calls: [] as {
    options: unknown;
    handlers: Record<string, unknown>;
    host: string;
    apiKey: string;
  }[],
}));

vi.mock("#/api/runtime-service/pty-attachment.api", () => ({
  attachPtySession: ({
    session,
    handlers,
    host,
    apiKey,
  }: {
    session: unknown;
    handlers: Record<string, unknown>;
    host: string;
    apiKey: string;
  }) => {
    attachMock.calls.push({ options: session, handlers, host, apiKey });
    return attachment;
  },
}));

vi.mock("#/api/agent-server-client-options", () => ({
  getAgentServerClientOptions: () => ({
    host: "http://local.test",
    apiKey: "session-key",
    workingDir: "workspace/project",
  }),
}));

const mockTerminal = vi.hoisted(() => {
  const state: {
    dataHandler: ((data: string) => void) | null;
    resizeHandler: ((size: { cols: number; rows: number }) => void) | null;
  } = { dataHandler: null, resizeHandler: null };
  return {
    state,
    open: vi.fn(),
    write: vi.fn(),
    writeln: vi.fn(),
    dispose: vi.fn(),
    reset: vi.fn(),
    loadAddon: vi.fn(),
    focus: vi.fn(),
    cols: 100,
    rows: 30,
    options: {},
    element: document.createElement("div"),
    onData: vi.fn((handler: (data: string) => void) => {
      state.dataHandler = handler;
      return { dispose: vi.fn() };
    }),
    onResize: vi.fn(
      (handler: (size: { cols: number; rows: number }) => void) => {
        state.resizeHandler = handler;
        return { dispose: vi.fn() };
      },
    ),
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

    cols = mockTerminal.cols;

    rows = mockTerminal.rows;
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit = vi.fn();
  },
}));

function typedText(): string {
  return mockTerminal.write.mock.calls.map(([text]) => String(text)).join("");
}

function type(data: string) {
  act(() => {
    mockTerminal.state.dataHandler?.(data);
  });
}

function handshake(extra: Record<string, unknown> = {}) {
  act(() => {
    (attachMock.calls[0].handlers.onReady as (info: unknown) => void)({
      sessionId: "session-1",
      shell: "/bin/bash",
      cwd: "/workspace/project",
      cols: 100,
      rows: 30,
      ...extra,
    });
  });
}

describe("SandboxTerminal attached shell", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    attachMock.calls = [];
    mockTerminal.state.dataHandler = null;
    mockTerminal.state.resizeHandler = null;
    global.ResizeObserver = vi.fn(function MockResizeObserver() {
      return { observe: vi.fn(), disconnect: vi.fn() };
    }) as unknown as typeof ResizeObserver;
  });

  it("attaches to the backend's sandbox shell without a conversation workspace", () => {
    // Act
    renderWithProviders(<SandboxTerminal />);

    // Assert: no cwd is sent, so the Agent Server opens its own workspace root.
    expect(attachMock.calls).toHaveLength(1);
    expect(attachMock.calls[0].options).toMatchObject({
      shell: null,
      cwd: null,
    });
  });

  it("forwards keystrokes verbatim, including control keys and arrows", () => {
    // Arrange: a real shell interprets these; the terminal must not filter them.
    renderWithProviders(<SandboxTerminal />);

    // Act
    type("cd /opt\r");
    type("\u0003");
    type("\u001b[A");

    // Assert
    expect(attachment.write.mock.calls.map(([data]) => data)).toEqual([
      "cd /opt\r",
      "\u0003",
      "\u001b[A",
    ]);
    expect(typedText()).toBe("");
  });

  it("renders PTY output byte-for-byte and mirrors the window size", async () => {
    // Arrange
    renderWithProviders(<SandboxTerminal />);
    const handlers = attachMock.calls[0].handlers as {
      onData: (chunk: string) => void;
    };

    // Act
    act(() => handlers.onData("user@sandbox:/workspace/project$ ls\r\n"));
    act(() => mockTerminal.state.resizeHandler?.({ cols: 132, rows: 43 }));

    // Assert: output is not newline-translated, and the shell learns the size.
    expect(mockTerminal.write).toHaveBeenCalledWith(
      "user@sandbox:/workspace/project$ ls\r\n",
    );
    expect(attachment.resize).toHaveBeenCalledWith(132, 43);
  });

  it("shows the attached shell and its directory once the session starts", async () => {
    // Arrange
    renderWithProviders(<SandboxTerminal />);

    // Act
    handshake();

    // Assert
    await waitFor(() => {
      expect(
        screen.getByText("/bin/bash · /workspace/project"),
      ).toBeInTheDocument();
    });
  });

  it("says so when the agent server has no PTY endpoint", async () => {
    // Arrange
    renderWithProviders(<SandboxTerminal />);
    const handlers = attachMock.calls[0].handlers as {
      onError: (error: Error) => void;
    };

    // Act
    act(() => handlers.onError(new Error("Terminal session did not start")));

    // Assert
    await waitFor(() => {
      expect(
        screen.getByTestId(SANDBOX_TERMINAL_UNAVAILABLE_TEST_ID),
      ).toBeInTheDocument();
    });
    expect(screen.getByText("TERMINAL$PTY_UNAVAILABLE")).toBeInTheDocument();
  });

  it("detaches the shell when the view unmounts", () => {
    // Arrange
    const { unmount } = renderWithProviders(<SandboxTerminal />);

    // Act
    unmount();

    // Assert
    expect(attachment.close).toHaveBeenCalledTimes(1);
  });
});
