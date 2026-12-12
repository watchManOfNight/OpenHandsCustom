import { FileClient } from "@openhands/typescript-client/clients";
import { assertActiveEnvironment } from "#/utils/assert-active-environment";
import { getActiveBackend } from "./backend-registry/active-store";
import {
  getAgentServerClientOptions,
  type AgentServerClientOverrides,
} from "./agent-server-client-options";
import { resolveAbsoluteAgentServerPath } from "./agent-server-home";

export function isWorkspaceRelativePath(path: string) {
  return (
    !/^[a-z]:|[\\\0]/i.test(path) &&
    path.split("/").every((part) => part && part !== "." && part !== "..")
  );
}

export async function saveWorkspaceText(
  target: AgentServerClientOverrides & {
    workingDir: string;
    path: string;
    conversationId: string;
  },
  original: string,
  text: string,
) {
  const { path, ...options } = target;
  if (!isWorkspaceRelativePath(path)) throw new Error("Invalid workspace path");
  const environment = getActiveBackend();
  const client = new FileClient(getAgentServerClientOptions(options));
  const root = await resolveAbsoluteAgentServerPath(
    options.workingDir,
    options,
  );
  const destination = root.replace(/[/\\]+$/, "") + "/" + path;
  const bytes = await client.downloadFile(destination);
  // The preview decoder strips the BOM. Preserve it on write and reject lossy decoding.
  const current = new TextDecoder("utf-8", {
    fatal: true,
    ignoreBOM: true,
  }).decode(bytes);
  const bom = current.startsWith("\uFEFF") ? "\uFEFF" : "";
  if (current !== bom + original) return "conflict";
  assertActiveEnvironment(environment);
  const result = await client.uploadTextFile(
    bom + text,
    destination,
    path.split("/").at(-1),
  );
  if (!result.success) throw new Error(result.message);
  return "saved";
}
