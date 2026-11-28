import { buildPtySocketUrl } from "#/utils/websocket-url";

/**
 * Browser transport for the Agent Server interactive terminal socket.
 *
 * TEMPORARY: this mirrors `PtyClient` in
 * `software-agent-sdk/clients/typescript/src/client/pty-client.ts`. Delete this
 * module and import the published client once a `@openhands/typescript-client`
 * release exports it; the wire protocol is unchanged.
 *
 * Wire protocol (`WS /sockets/pty`):
 * - client sends `{type:create}` once, then `{type:input|resize|close}`
 * - server answers `{type:created|exit|error}` as JSON text frames and the
 *   PTY's bytes (ANSI escapes included) as binary frames
 * - the session ends with the socket: reconnecting starts a fresh shell
 */

export const PTY_CREATE_MESSAGE = "create";
export const PTY_INPUT_MESSAGE = "input";
export const PTY_RESIZE_MESSAGE = "resize";
export const PTY_CLOSE_MESSAGE = "close";
export const PTY_AUTH_MESSAGE = "auth";

const AUTH_FIELD = "session_api_key";
const SOCKET_OPEN = 1;
const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;
const START_TIMEOUT_MS = 10_000;

export interface PtySessionInfo {
  sessionId: string;
  shell: string;
  cwd: string;
  cols: number;
  rows: number;
}

export interface PtyAttachOptions {
  shell?: string | null;
  cwd?: string | null;
  cols?: number;
  rows?: number;
}

export interface PtyAttachHandlers {
  onReady?: (session: PtySessionInfo) => void;
  /** PTY output as it arrives: raw text, escape sequences included. */
  onData: (chunk: string) => void;
  onExit?: (code: number | null) => void;
  onError?: (error: Error) => void;
  onClose?: () => void;
}

function toSessionInfo(payload: Record<string, unknown>): PtySessionInfo {
  return {
    sessionId: String(payload.session_id ?? ""),
    shell: String(payload.shell ?? ""),
    cwd: String(payload.cwd ?? ""),
    cols: Number(payload.cols ?? DEFAULT_COLS),
    rows: Number(payload.rows ?? DEFAULT_ROWS),
  };
}

/** PTY bytes arrive as binary frames; control frames are JSON text. */
function decodeBinaryFrame(data: unknown): string {
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
  if (ArrayBuffer.isView(data)) return new TextDecoder().decode(data);
  return String(data);
}

export class PtyAttachment {
  private opened = false;

  private closed = false;

  constructor(
    private readonly socket: WebSocket,
    private readonly options: PtyAttachOptions,
    private readonly handlers: PtyAttachHandlers,
    private readonly apiKey?: string,
  ) {
    this.socket.binaryType = "arraybuffer";
    this.socket.onopen = () => this.onOpen();
    this.socket.onmessage = (event: MessageEvent) => this.onMessage(event);
    this.socket.onerror = () => this.fail(new Error("Terminal socket error"));
    this.socket.onclose = () => {
      if (this.closed) return;
      this.closed = true;
      this.handlers.onClose?.();
    };
  }

  /** Keystrokes, including control characters (`\r`, `\u0003`, `\t`). */
  write(data: string): void {
    if (!data || this.socket.readyState !== SOCKET_OPEN) return;
    this.socket.send(JSON.stringify({ type: PTY_INPUT_MESSAGE, data }));
  }

  resize(cols: number, rows: number): void {
    if (this.socket.readyState !== SOCKET_OPEN) return;
    this.socket.send(JSON.stringify({ type: PTY_RESIZE_MESSAGE, cols, rows }));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.socket.readyState === SOCKET_OPEN) {
      this.socket.send(JSON.stringify({ type: PTY_CLOSE_MESSAGE }));
    }
    this.socket.close();
    this.handlers.onClose?.();
  }

  private onOpen(): void {
    // First-message auth keeps the key out of the URL and proxy logs.
    if (this.apiKey) {
      this.socket.send(
        JSON.stringify({ type: PTY_AUTH_MESSAGE, [AUTH_FIELD]: this.apiKey }),
      );
    }
    this.socket.send(
      JSON.stringify({
        type: PTY_CREATE_MESSAGE,
        shell: this.options.shell ?? null,
        cwd: this.options.cwd ?? null,
        cols: this.options.cols ?? DEFAULT_COLS,
        rows: this.options.rows ?? DEFAULT_ROWS,
      }),
    );
    setTimeout(() => {
      if (!this.opened && !this.closed) {
        this.fail(
          new Error("The Agent Server did not start an interactive terminal"),
        );
      }
    }, START_TIMEOUT_MS);
  }

  private onMessage(event: MessageEvent): void {
    if (typeof event.data === "string") {
      const control = this.parseControl(event.data);
      if (control) {
        this.handleControl(control);
        return;
      }
      this.handlers.onData(event.data);
      return;
    }
    this.handlers.onData(decodeBinaryFrame(event.data));
  }

  private parseControl(text: string): Record<string, unknown> | null {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      return typeof parsed.type === "string" ? parsed : null;
    } catch {
      return null;
    }
  }

  private handleControl(control: Record<string, unknown>): void {
    switch (control.type) {
      case "created":
        this.opened = true;
        this.handlers.onReady?.(toSessionInfo(control));
        return;
      case "exit":
        this.handlers.onExit?.(
          typeof control.code === "number" ? control.code : null,
        );
        this.close();
        return;
      case "error":
        this.fail(new Error(String(control.error ?? "Terminal failed")));
        return;
      default:
        return;
    }
  }

  private fail(error: Error): void {
    this.handlers.onError?.(error);
    this.close();
  }
}

export interface AttachPtySessionOptions {
  /** Backend host; the socket host is derived from it. */
  host: string;
  apiKey?: string | null;
  session?: PtyAttachOptions;
  handlers: PtyAttachHandlers;
  createWebSocket?: (url: string) => WebSocket;
}

/** Opens one PTY session. Call `close()` on unmount; the shell dies with it. */
export function attachPtySession({
  host,
  apiKey,
  session,
  handlers,
  createWebSocket,
}: AttachPtySessionOptions): PtyAttachment {
  const socket = createWebSocket
    ? createWebSocket(buildPtySocketUrl(host))
    : new WebSocket(buildPtySocketUrl(host));
  return new PtyAttachment(
    socket,
    session ?? {},
    handlers,
    apiKey ?? undefined,
  );
}
