import { create } from "zustand";
import type { QueryClient } from "@tanstack/react-query";
import { useWorkspaceMutationCounter } from "#/stores/use-workspace-mutation-counter";
import { saveWorkspaceText } from "#/api/save-workspace-text";

export interface Draft {
  target: Parameters<typeof saveWorkspaceText>[0];
  text: string;
  original: string;
  status: "editing" | "saving" | "error" | "conflict";
}

// Keep source in memory only, including when the Files panel unmounts.
export const useFileDrafts = create<{
  files: Map<string, Draft>;
  update: (id: string, draft: Draft | null) => void;
}>((set) => ({
  files: new Map(),
  update: (id, draft) =>
    set((state) => {
      const files = new Map(state.files);
      if (draft) files.set(id, draft);
      else files.delete(id);
      return { files };
    }),
}));

export async function saveFileDraft(id: string, queries: QueryClient) {
  const { files, update } = useFileDrafts.getState();
  const draft = files.get(id);
  if (!draft || draft.status === "saving") return false;
  update(id, { ...draft, status: "saving" });
  try {
    const result = await saveWorkspaceText(
      draft.target,
      draft.original,
      draft.text,
    );
    if (result === "conflict") {
      update(id, { ...draft, status: "conflict" });
      return false;
    }
  } catch {
    update(id, { ...draft, status: "error" });
    return false;
  }
  useWorkspaceMutationCounter.getState().recordSave();
  for (const key of ["file_changes", "file_diff"]) {
    void queries.invalidateQueries({ queryKey: [key] });
  }
  // Keep the model mounted while replacing its on-disk baseline.
  await queries.invalidateQueries({
    queryKey: ["workspace-file-content", draft.target.conversationId],
  });
  update(id, null);
  return true;
}

function warnBeforeUnload(event: BeforeUnloadEvent) {
  event.preventDefault();
}

useFileDrafts.subscribe(({ files }) => {
  if (files.size) {
    window.addEventListener("beforeunload", warnBeforeUnload);
  } else {
    window.removeEventListener("beforeunload", warnBeforeUnload);
  }
});
