import React from "react";
import { useTranslation } from "react-i18next";
import { useTerminal } from "#/hooks/use-terminal";
import "@xterm/xterm/css/xterm.css";
import { useInteractiveBash } from "#/hooks/use-interactive-bash";
import { useTerminalCommandLine } from "#/hooks/use-terminal-command-line";
import { useActiveConversation } from "#/hooks/query/use-active-conversation";
import { useOptionalConversationId } from "#/hooks/use-conversation-id";
import { RUNTIME_INACTIVE_STATES } from "#/types/agent-state";
import { useTerminalSessionEntries } from "#/stores/terminal-session-store";
import { cn } from "#/utils/utils";
import { useAgentState } from "#/hooks/use-agent-state";
import { WaitingForRuntimeMessage } from "../chat/waiting-for-runtime-message";
import { EmptyTerminalMessage } from "./empty-terminal-message";

/**
 * Conversation tab terminal: the agent's replayed bash history followed by a
 * shell the user can type into, running in this conversation's workspace.
 */
function Terminal() {
  const { t } = useTranslation("openhands");
  const { curAgentState } = useAgentState();
  const { conversationId } = useOptionalConversationId();
  const { data: conversation } = useActiveConversation();
  const sessionEntries = useTerminalSessionEntries(conversationId ?? null);

  const isRuntimeInactive = RUNTIME_INACTIVE_STATES.includes(curAgentState);
  const workingDir = conversation?.workspace?.working_dir ?? null;
  // A typed command runs on the conversation runtime, so input is only accepted
  // once that runtime is up and its workspace is known.
  const canType = !isRuntimeInactive && Boolean(workingDir);

  const { isRunning, run, stop, complete } = useInteractiveBash(
    {
      conversationUrl: conversation?.conversation_url ?? null,
      sessionApiKey: conversation?.session_api_key ?? null,
      conversationId: conversationId ?? null,
      workingDir,
    },
    canType,
  );

  // The submit handler needs the terminal's writer, and the terminal's input
  // handler needs the submit handler: route the typed line through a ref so
  // neither depends on declaration order and the xterm instance is stable.
  const submitRef = React.useRef<(command: string) => void>(() => {});
  const input = React.useMemo(
    () =>
      canType
        ? {
            submit: (command: string) => submitRef.current(command),
            interrupt: stop,
            complete,
          }
        : undefined,
    [canType, complete, stop],
  );

  const { ref, hasOutput, write, skipEntry, focus, getRenderGeneration } =
    useTerminal({
      sessionEntries,
      interactive: true,
      input,
      inputSuppressed: isRunning,
    });

  const submit = useTerminalCommandLine({
    scopeId: conversationId ?? null,
    run,
    write,
    skipEntry,
    getRenderGeneration,
    translate: t,
  });
  submitRef.current = submit;

  const hideTerminalSurface = isRuntimeInactive || (!hasOutput && !canType);

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      {isRuntimeInactive && <WaitingForRuntimeMessage className="pt-16" />}

      {!isRuntimeInactive && !hasOutput && !canType && <EmptyTerminalMessage />}

      <div
        className={cn(
          "flex-1 min-h-0 p-4",
          hideTerminalSurface &&
            "pointer-events-none absolute inset-0 h-0 w-0 overflow-hidden p-0 opacity-0",
        )}
        onClick={focus}
      >
        <div ref={ref} className="h-full w-full" />
      </div>
    </div>
  );
}

export default Terminal;
