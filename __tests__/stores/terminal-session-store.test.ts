import { beforeEach, describe, expect, it } from "vitest";
import {
  createTerminalSessionEntry,
  useTerminalSessionStore,
} from "#/stores/terminal-session-store";

const CONVERSATION_ID = "conversation-1";
const OTHER_CONVERSATION_ID = "conversation-2";

function entries(conversationId: string) {
  return useTerminalSessionStore.getState().sessions[conversationId] ?? [];
}

describe("terminal session store", () => {
  beforeEach(() => {
    useTerminalSessionStore.setState({ sessions: {} });
  });

  it("keeps one transcript per conversation in append order", () => {
    // Arrange
    const command = createTerminalSessionEntry("input", "ls");
    const output = createTerminalSessionEntry("output", "file.txt");

    // Act
    useTerminalSessionStore.getState().appendEntry(CONVERSATION_ID, command);
    useTerminalSessionStore.getState().appendEntry(CONVERSATION_ID, output);
    useTerminalSessionStore
      .getState()
      .appendEntry(
        OTHER_CONVERSATION_ID,
        createTerminalSessionEntry("input", "pwd"),
      );

    // Assert
    expect(entries(CONVERSATION_ID)).toEqual([command, output]);
    expect(entries(OTHER_CONVERSATION_ID)).toHaveLength(1);
  });

  it("caps a transcript at the most recent entries", () => {
    // Arrange
    const total = 205;

    // Act
    for (let index = 0; index < total; index += 1) {
      useTerminalSessionStore
        .getState()
        .appendEntry(
          CONVERSATION_ID,
          createTerminalSessionEntry("output", `${index}`),
        );
    }

    // Assert
    const transcript = entries(CONVERSATION_ID);
    expect(transcript).toHaveLength(200);
    expect(transcript[transcript.length - 1].content).toBe("204");
  });
});
