import { expect, it, vi } from "vitest";
import { saveWorkspaceText } from "#/api/save-workspace-text";

const downloadFile = vi.fn();
const uploadTextFile = vi.fn();
vi.mock("@openhands/typescript-client/clients", () => ({
  FileClient: class {
    downloadFile = downloadFile;
    uploadTextFile = uploadTextFile;
  },
}));
vi.mock("#/api/agent-server-client-options", () => ({
  getAgentServerClientOptions: () => ({ host: "localhost" }),
}));

const target = {
  conversationId: "c1",
  workingDir: "/work",
  path: "nested/example.ts",
};

it("saves the exact nested file and preserves a UTF-8 BOM", async () => {
  downloadFile.mockResolvedValueOnce(
    new TextEncoder().encode("\uFEFFold").buffer,
  );
  uploadTextFile.mockResolvedValueOnce({ success: true });
  await saveWorkspaceText(target, "old", "new");
  expect(uploadTextFile).toHaveBeenCalledWith(
    "\uFEFFnew",
    "/work/nested/example.ts",
    "example.ts",
  );
});

it("refuses to overwrite an external edit", async () => {
  downloadFile.mockResolvedValueOnce(new TextEncoder().encode("agent").buffer);
  await expect(saveWorkspaceText(target, "old", "draft")).resolves.toBe(
    "conflict",
  );
  expect(uploadTextFile).not.toHaveBeenCalled();
});

it("rejects paths outside the workspace before reading", async () => {
  await expect(
    saveWorkspaceText({ ...target, path: "../outside" }, "", "draft"),
  ).rejects.toThrow();
  expect(downloadFile).not.toHaveBeenCalled();
});
