import { beforeEach, describe, expect, it, vi } from "vitest";

const client = vi.hoisted(() => ({
  startCommand: vi.fn(),
  searchEvents: vi.fn(),
  stopCommand: vi.fn(),
  close: vi.fn(),
}));

vi.mock("@openhands/typescript-client/clients", () => ({
  BashClient: class {
    startCommand = client.startCommand;

    searchEvents = client.searchEvents;

    stopCommand = client.stopCommand;

    close = client.close;
  },
}));

// The session only needs a resolvable agent-server address; backend registry
// discovery is covered by the option builder's own tests.
vi.mock("#/api/agent-server-client-options", () => ({
  getAgentServerClientOptions: () => ({
    host: "http://localhost:3000",
    workingDir: "/workspace/project",
  }),
}));

import { InteractiveBashSession } from "#/api/bash-service/interactive-bash-session";

function bashOutput(overrides: {
  order: number;
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
}) {
  return {
    kind: "BashOutput" as const,
    id: `output-${overrides.order}`,
    command_id: "cmd-1",
    order: overrides.order,
    stdout: overrides.stdout ?? null,
    stderr: overrides.stderr ?? null,
    exit_code: overrides.exitCode ?? null,
  };
}

function createSession() {
  return new InteractiveBashSession({
    conversationId: "conversation-1",
    workingDir: "/workspace/project",
    pollIntervalMs: 0,
  });
}

describe("InteractiveBashSession", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client.startCommand.mockResolvedValue({ kind: "BashCommand", id: "cmd-1" });
  });

  it("streams output events until the command reports an exit code", async () => {
    // Arrange
    client.searchEvents
      .mockResolvedValueOnce({
        items: [bashOutput({ order: 0, stdout: "hel" })],
      })
      .mockResolvedValueOnce({
        items: [bashOutput({ order: 1, stdout: "lo\n", exitCode: 0 })],
      });
    const onOutput = vi.fn();

    // Act
    const result = await createSession().run("echo hello", onOutput);

    // Assert
    expect(onOutput.mock.calls).toEqual([["hel"], ["lo\n"]]);
    expect(result).toEqual({ exitCode: 0, interrupted: false });
    expect(client.searchEvents).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ command_id__eq: "cmd-1", order__gt: -1 }),
    );
    expect(client.searchEvents).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ command_id__eq: "cmd-1", order__gt: 0 }),
    );
  });

  it("runs the command in the conversation workspace with a server timeout", async () => {
    // Arrange
    client.searchEvents.mockResolvedValue({
      items: [bashOutput({ order: 0, exitCode: 0 })],
    });

    // Act
    await createSession().run("pwd", vi.fn());

    // Assert
    expect(client.startCommand).toHaveBeenCalledWith({
      command: expect.stringContaining("pwd"),
      cwd: "/workspace/project",
      timeout: expect.any(Number),
    });
  });

  it("keeps the working directory across commands", async () => {
    // Arrange: the first command reports that the user cd-ed into /srv.
    client.searchEvents
      .mockResolvedValueOnce({
        items: [
          bashOutput({
            order: 0,
            stdout: "\u001eOHCWD:/srv\u001f",
            exitCode: 0,
          }),
        ],
      })
      .mockResolvedValue({ items: [bashOutput({ order: 0, exitCode: 0 })] });
    const session = createSession();

    // Act
    await session.run("cd /srv", vi.fn());
    await session.run("ls", vi.fn());

    // Assert: the second command is run from the directory the first one left.
    expect(client.startCommand.mock.calls[1][0]).toMatchObject({
      command: expect.stringContaining("cd '/srv'"),
      cwd: "/srv",
    });
  });

  it("never shows the working-directory probe, even when it is split", async () => {
    // Arrange: the sentinel arrives in two output events.
    client.searchEvents
      .mockResolvedValueOnce({
        items: [bashOutput({ order: 0, stdout: "listing\u001eOHC" })],
      })
      .mockResolvedValueOnce({
        items: [bashOutput({ order: 1, stdout: "WD:/srv\u001f", exitCode: 0 })],
      });
    const onOutput = vi.fn();

    // Act
    await createSession().run("ls", onOutput);

    // Assert
    expect(onOutput.mock.calls.flat().join("")).toBe("listing");
  });

  it("stops a running command and keeps streaming its final output", async () => {
    // Arrange: the second poll hangs until the interrupt has been recorded, so
    // the session observes it before the final output arrives.
    let releaseFinalOutput = () => {};
    const finalOutputGate = new Promise<void>((resolve) => {
      releaseFinalOutput = resolve;
    });
    client.searchEvents
      .mockResolvedValueOnce({ items: [bashOutput({ order: 0, stdout: "x" })] })
      .mockImplementation(async () => {
        await finalOutputGate;
        return {
          items: [bashOutput({ order: 1, stdout: "^C\n", exitCode: 130 })],
        };
      });
    const session = createSession();
    const onOutput = vi.fn();

    // Act
    const running = session.run("sleep 100", onOutput);
    await vi.waitFor(() => {
      expect(client.searchEvents).toHaveBeenCalledTimes(2);
    });
    await session.stop();
    releaseFinalOutput();
    const result = await running;

    // Assert
    expect(client.stopCommand).toHaveBeenCalledWith("cmd-1");
    expect(result).toEqual({ exitCode: 130, interrupted: true });
    expect(onOutput).toHaveBeenLastCalledWith("^C\n");
  });

  it("ignores an interrupt when no command is running", async () => {
    // Arrange
    const session = createSession();

    // Act
    await session.stop();

    // Assert
    expect(client.stopCommand).not.toHaveBeenCalled();
  });

  it("rejects when the agent server returns no command id", async () => {
    // Arrange
    client.startCommand.mockResolvedValue({ kind: "BashCommand" });

    // Act + Assert
    await expect(createSession().run("pwd", vi.fn())).rejects.toThrow(
      /bash command id/,
    );
    expect(client.searchEvents).not.toHaveBeenCalled();
  });

  it("lists matching paths for Tab completion inside the tracked directory", async () => {
    // Arrange: the shell reports two matches, then the cwd probe.
    client.searchEvents
      .mockResolvedValueOnce({
        items: [
          bashOutput({
            order: 0,
            stdout: "cd /srv\u001eOHCWD:/srv\u001f",
            exitCode: 0,
          }),
        ],
      })
      .mockResolvedValue({
        items: [
          bashOutput({
            order: 0,
            stdout: "src/\nmain.ts\n\u001eOHCWD:/srv\u001f",
            exitCode: 0,
          }),
        ],
      });
    const session = createSession();
    await session.run("cd /srv", vi.fn());

    // Act
    const candidates = await session.complete("s");

    // Assert: the glob runs in /srv and the working-directory probe never leaks
    // into the candidate list.
    expect(client.startCommand.mock.calls[1][0]).toMatchObject({
      command: expect.stringContaining("for candidate in 's'*"),
      cwd: "/srv",
    });
    expect(candidates).toEqual(["src/", "main.ts"]);
  });

  it("offers no completion while a command is still running", async () => {
    // Arrange
    client.searchEvents.mockImplementation(
      () => new Promise(() => {}) as never,
    );
    const session = createSession();
    void session.run("sleep 60", vi.fn());
    await vi.waitFor(() => {
      expect(client.searchEvents).toHaveBeenCalled();
    });

    // Act
    const candidates = await session.complete("s");

    // Assert
    expect(candidates).toEqual([]);
    expect(client.startCommand).toHaveBeenCalledTimes(1);
  });

  it("offers no completion when the shell request fails", async () => {
    // Arrange
    client.searchEvents.mockRejectedValue(new Error("sandbox is gone"));

    // Act
    const candidates = await createSession().complete("s");

    // Assert
    expect(candidates).toEqual([]);
  });

  it("closes the client once on dispose", async () => {
    // Arrange
    client.searchEvents.mockResolvedValue({
      items: [bashOutput({ order: 0, exitCode: 0 })],
    });
    const session = createSession();
    await session.run("pwd", vi.fn());

    // Act
    session.dispose();
    session.dispose();

    // Assert
    expect(client.close).toHaveBeenCalledTimes(1);
  });
});
