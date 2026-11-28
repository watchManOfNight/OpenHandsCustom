import type { BashEvent, BashOutput } from "@openhands/typescript-client";
import { BashClient } from "@openhands/typescript-client/clients";
import { getAgentServerClientOptions } from "../agent-server-client-options";

/**
 * Streaming shell session for the conversation terminal tab.
 *
 * The Agent Server exposes a command lifecycle (`start_bash_command` →
 * `bash_events` → `bash_commands/{id}/stop`), not a PTY attach endpoint, so a
 * user-typed command is started as a normal bash command and its output events
 * are polled as they land. That gives incremental output and an interrupt
 * (`Ctrl-C` → stop) without asking Canvas to own a process.
 */

/** How often an in-flight command is polled for new output events. */
const OUTPUT_POLL_INTERVAL_MS = 400;

/** Server-side cap for one terminal command, in seconds. */
export const INTERACTIVE_COMMAND_TIMEOUT_SECONDS = 300;

/** Page size for one output poll. Server default is 100; ask for a full page. */
const OUTPUT_PAGE_LIMIT = 100;

/** `order__gt` is exclusive, so start one below the first emitted order (0). */
const FIRST_OUTPUT_ORDER = -1;

/** Wall-clock headroom past the server timeout before Canvas gives up. */
const OUTPUT_DEADLINE_GRACE_MS = 30_000;

/** How long a stopped command may take to report its final exit code. */
const STOP_GRACE_MS = 5_000;

const MISSING_COMMAND_ID_ERROR =
  "Agent Server did not return a bash command id for the terminal command";

export interface InteractiveBashSessionOptions {
  conversationUrl?: string | null;
  sessionApiKey?: string | null;
  conversationId?: string | null;
  /**
   * Directory the typed command runs in. Omitted for a host-level session,
   * where the Agent Server runs the command in its own workspace root.
   */
  workingDir?: string | null;
  /** Overridable for tests; production uses the polling interval above. */
  pollIntervalMs?: number;
}

export interface InteractiveBashRunResult {
  /** Null when the command never reported an exit code (for example on stop). */
  exitCode: number | null;
  /** True when the user interrupted the command instead of it finishing. */
  interrupted: boolean;
}

/**
 * The Agent Server runs each typed command in its own shell, so a `cd` would
 * otherwise be forgotten by the next command. Every command therefore ends by
 * printing its working directory between two control characters, which is
 * stripped from the visible output and used to prefix the next command.
 */
const CWD_SENTINEL_START = "\u001eOHCWD:";
const CWD_SENTINEL_END = "\u001f";
const CWD_SENTINEL_PRINT = `printf '\\036OHCWD:%s\\037' "$PWD"`;

/** POSIX single-quoting, so a path with spaces or quotes cannot break out. */
function quoteShellArgument(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** Longest suffix of `text` that could still become the sentinel start. */
function pendingSentinelLength(text: string): number {
  const maxLength = Math.min(CWD_SENTINEL_START.length - 1, text.length);
  for (let length = maxLength; length > 0; length -= 1) {
    if (text.endsWith(CWD_SENTINEL_START.slice(0, length))) return length;
  }
  return 0;
}

/** `command`, followed by the working-directory probe, in one shell script. */
function withWorkingDirectory(
  command: string,
  directory: string | null,
): string {
  const enter = directory
    ? `cd ${quoteShellArgument(directory)} 2>/dev/null || :; `
    : "";
  return `${enter}${command}\n${CWD_SENTINEL_PRINT}`;
}

/**
 * Lists paths matching `fragment` in the shell itself.
 *
 * There is no interactive shell to ask, so completion runs a glob: directories
 * are reported with a trailing `/`, and an unmatched glob is filtered out by
 * the `[ -e ]` guard instead of echoing the pattern back.
 */
function completionScript(fragment: string): string {
  return [
    `for candidate in ${quoteShellArgument(fragment)}*; do`,
    `[ -e "$candidate" ] || continue;`,
    `if [ -d "$candidate" ]; then printf '%s/\\n' "$candidate"; else printf '%s\\n' "$candidate"; fi;`,
    `done`,
  ].join(" ");
}

function isBashOutput(event: BashEvent): event is BashOutput {
  return event.kind === "BashOutput";
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export class InteractiveBashSession {
  private client: BashClient | null = null;

  private runningCommandId: string | null = null;

  private stopDeadline: number | null = null;

  /** Working directory reported by the last finished command. */
  private workingDirectory: string | null = null;

  /** Output held back while it might still be part of a sentinel. */
  private pendingOutput = "";

  constructor(private readonly options: InteractiveBashSessionOptions) {}

  /**
   * Start `command` and stream its output through `onOutput` until it exits.
   * Resolves with the final exit code, or with `interrupted: true` when the
   * command was stopped and reported no exit code.
   */
  async run(
    command: string,
    onOutput: (chunk: string) => void,
  ): Promise<InteractiveBashRunResult> {
    return this.execute(
      withWorkingDirectory(command, this.workingDirectory),
      onOutput,
    );
  }

  /**
   * One shell invocation: sends the script, polls its output and stops when the
   * command reports an exit code. `command` is already a complete script.
   */
  private async execute(
    command: string,
    onOutput: (chunk: string) => void,
  ): Promise<InteractiveBashRunResult> {
    const client = this.getClient();
    this.stopDeadline = null;
    this.pendingOutput = "";
    const started = await client.startCommand({
      command,
      // The session's own working directory wins over the configured one: it
      // carries whatever the user last `cd`-ed into.
      ...(this.workingDirectory || this.options.workingDir
        ? { cwd: this.workingDirectory ?? this.options.workingDir ?? undefined }
        : {}),
      timeout: INTERACTIVE_COMMAND_TIMEOUT_SECONDS,
    });
    const commandId = started.id;
    if (!commandId) {
      throw new Error(MISSING_COMMAND_ID_ERROR);
    }
    this.runningCommandId = commandId;
    const deadline =
      Date.now() +
      (INTERACTIVE_COMMAND_TIMEOUT_SECONDS * 1000 + OUTPUT_DEADLINE_GRACE_MS);
    let order = FIRST_OUTPUT_ORDER;

    try {
      for (;;) {
        const page = await client.searchEvents({
          kind__eq: "BashOutput",
          command_id__eq: commandId,
          order__gt: order,
          sort_order: "TIMESTAMP",
          limit: OUTPUT_PAGE_LIMIT,
        });

        let exitCode: number | null = null;
        for (const event of page.items) {
          if (!isBashOutput(event)) continue;
          if (typeof event.order === "number" && event.order > order) {
            order = event.order;
          }
          const chunk = `${event.stdout ?? ""}${event.stderr ?? ""}`;
          if (chunk) {
            const visible = this.stripWorkingDirectory(chunk, false);
            if (visible) onOutput(visible);
          }
          if (event.exit_code !== null && event.exit_code !== undefined) {
            exitCode = event.exit_code;
          }
        }

        if (exitCode !== null) {
          const tail = this.stripWorkingDirectory("", true);
          if (tail) onOutput(tail);
          return { exitCode, interrupted: this.stopDeadline !== null };
        }
        const now = Date.now();
        if (this.stopDeadline !== null && now >= this.stopDeadline) {
          return { exitCode: null, interrupted: true };
        }
        if (now >= deadline) {
          await this.stop();
          throw new Error(
            `Terminal command did not finish within ${INTERACTIVE_COMMAND_TIMEOUT_SECONDS}s`,
          );
        }
        await sleep(this.options.pollIntervalMs ?? OUTPUT_POLL_INTERVAL_MS);
      }
    } finally {
      this.runningCommandId = null;
      this.stopDeadline = null;
    }
  }

  /** Interrupt the running command. No-op when nothing is running. */
  async stop(): Promise<void> {
    const commandId = this.runningCommandId;
    if (!commandId) return;
    this.stopDeadline = Date.now() + STOP_GRACE_MS;
    await this.getClient().stopCommand(commandId);
  }

  /**
   * Paths in the session's working directory that start with `fragment`, for
   * Tab completion. Directories end with `/`. Resolves empty on failure, so a
   * Tab can never surface a transport error as if it were a result.
   */
  async complete(fragment: string): Promise<string[]> {
    // Completion is only offered from an idle prompt; running it while a command
    // streams would swap the tracked command id under it.
    if (this.runningCommandId) return [];
    let collected = "";
    try {
      await this.execute(
        withWorkingDirectory(completionScript(fragment), this.workingDirectory),
        (chunk) => {
          collected += chunk;
        },
      );
    } catch {
      return [];
    }
    return collected.split("\n").filter((line) => line.length > 0);
  }

  dispose(): void {
    this.runningCommandId = null;
    this.stopDeadline = null;
    this.workingDirectory = null;
    this.pendingOutput = "";
    this.client?.close();
    this.client = null;
  }

  /**
   * Removes working-directory sentinels from a chunk, remembering the path they
   * report. A trailing fragment that could still be the start of a sentinel is
   * held back until the next chunk (or `flush`) so nothing leaks to the screen.
   */
  private stripWorkingDirectory(chunk: string, flush: boolean): string {
    let buffer = this.pendingOutput + chunk;
    let visible = "";

    for (;;) {
      const start = buffer.indexOf(CWD_SENTINEL_START);
      if (start < 0) {
        const held = flush ? 0 : pendingSentinelLength(buffer);
        visible += buffer.slice(0, buffer.length - held);
        buffer = buffer.slice(buffer.length - held);
        break;
      }

      visible += buffer.slice(0, start);
      const pathStart = start + CWD_SENTINEL_START.length;
      const end = buffer.indexOf(CWD_SENTINEL_END, pathStart);
      if (end < 0) {
        buffer = buffer.slice(start);
        break;
      }
      const reported = buffer.slice(pathStart, end);
      if (reported) this.workingDirectory = reported;
      buffer = buffer.slice(end + CWD_SENTINEL_END.length);
    }

    this.pendingOutput = buffer;
    return visible;
  }

  private getClient(): BashClient {
    this.client ??= new BashClient(
      getAgentServerClientOptions({
        ...(this.options.conversationUrl
          ? { conversationUrl: this.options.conversationUrl }
          : {}),
        ...(this.options.sessionApiKey
          ? { sessionApiKey: this.options.sessionApiKey }
          : {}),
        ...(this.options.conversationId
          ? { conversationId: this.options.conversationId }
          : {}),
        ...(this.options.workingDir
          ? { workingDir: this.options.workingDir }
          : {}),
      }),
    );
    return this.client;
  }
}
