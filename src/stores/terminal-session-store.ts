import { create } from "zustand";
import { randomUUID } from "#/utils/random-uuid";

/**
 * Transcript of the commands the user typed into the conversation terminal.
 *
 * This is presentation state, not an Agent Server transcript: the agent's own
 * bash history is replayed from the event store, while this store keeps the
 * user's interleaved shell session alive across tab switches and remounts.
 * It owns one entry list per conversation and is the only writer.
 */

export interface TerminalSessionEntry {
  id: string;
  type: "input" | "output";
  content: string;
}

/** Bounds one conversation's transcript so a long session cannot grow forever. */
const MAX_SESSION_ENTRIES = 200;

const EMPTY_ENTRIES: TerminalSessionEntry[] = [];

interface TerminalSessionState {
  sessions: Record<string, TerminalSessionEntry[]>;
  appendEntry: (conversationId: string, entry: TerminalSessionEntry) => void;
}

export const useTerminalSessionStore = create<TerminalSessionState>((set) => ({
  sessions: {},
  appendEntry: (conversationId, entry) =>
    set((state) => {
      const entries = [
        ...(state.sessions[conversationId] ?? EMPTY_ENTRIES),
        entry,
      ];
      return {
        sessions: {
          ...state.sessions,
          [conversationId]: entries.slice(-MAX_SESSION_ENTRIES),
        },
      };
    }),
}));

/** Creates the entry a caller appends after a user-typed command completes. */
export function createTerminalSessionEntry(
  type: TerminalSessionEntry["type"],
  content: string,
): TerminalSessionEntry {
  return { id: randomUUID(), type, content };
}

/** React selector for one conversation's entries, empty when there is none. */
export function useTerminalSessionEntries(
  conversationId: string | null,
): TerminalSessionEntry[] {
  return useTerminalSessionStore(
    (state) =>
      (conversationId && state.sessions[conversationId]) || EMPTY_ENTRIES,
  );
}
