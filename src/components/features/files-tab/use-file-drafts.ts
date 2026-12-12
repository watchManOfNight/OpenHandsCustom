import { create } from "zustand";
import type { saveWorkspaceText } from "#/api/save-workspace-text";

interface Draft {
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

export function closeFileDraft(id: string, prompt: string) {
  const { files, update } = useFileDrafts.getState();
  const draft = files.get(id);
  if (!draft) return true;
  if (
    draft.status === "saving" ||
    (draft.text !== draft.original && !window.confirm(prompt))
  )
    return false;
  update(id, null);
  return true;
}

function warnBeforeUnload(event: BeforeUnloadEvent) {
  event.preventDefault();
}

useFileDrafts.subscribe(({ files }) => {
  if ([...files.values()].some((file) => file.text !== file.original)) {
    window.addEventListener("beforeunload", warnBeforeUnload);
  } else {
    window.removeEventListener("beforeunload", warnBeforeUnload);
  }
});
