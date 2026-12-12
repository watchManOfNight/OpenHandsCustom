/* eslint-disable import-x/default -- Vite generates the default Worker constructors for ?worker imports. */
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import TypeScriptWorker from "monaco-editor/language/typescript/ts.worker?worker";
import JsonWorker from "monaco-editor/language/json/json.worker?worker";
import HtmlWorker from "monaco-editor/language/html/html.worker?worker";
import CssWorker from "monaco-editor/language/css/css.worker?worker";
/* eslint-enable import-x/default */
import * as monacoEditor from "monaco-editor";
import { Editor, loader } from "@monaco-editor/react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useColorTheme } from "#/hooks/use-color-theme";
import { COLOR_THEMES } from "#/themes/color-themes";
import { I18nKey } from "#/i18n/declaration";
import { getLanguageFromPath } from "#/utils/get-language-from-path";
import { saveWorkspaceText } from "#/api/save-workspace-text";
import { useWorkspaceMutationCounter } from "#/stores/use-workspace-mutation-counter";
import { closeFileDraft, useFileDrafts } from "./use-file-drafts";

// Vite must bundle Monaco's workers separately. Respect an embedding host's loader.
if (!self.MonacoEnvironment) {
  self.MonacoEnvironment = {
    getWorker(_, label) {
      switch (label) {
        case "typescript":
        case "javascript":
          return new TypeScriptWorker();
        case "json":
          return new JsonWorker();
        case "html":
          return new HtmlWorker();
        case "css":
        case "scss":
        case "less":
          return new CssWorker();
        default:
          return new EditorWorker();
      }
    },
  };
}
loader.config({ monaco: monacoEditor });

export default function WorkspaceEditor({ id }: { id: string }) {
  const { t } = useTranslation("openhands");
  const theme = useColorTheme();
  const queries = useQueryClient();
  const draft = useFileDrafts((s) => s.files.get(id))!;
  const update = useFileDrafts((s) => s.update);
  const { target, text, original, status } = draft;
  const dirty = text !== original;
  const saving = status === "saving";
  async function save() {
    const current = useFileDrafts.getState().files.get(id);
    if (
      !current ||
      current.status === "saving" ||
      current.text === current.original
    )
      return;
    update(id, { ...current, status: "saving" });
    try {
      const result = await saveWorkspaceText(
        current.target,
        current.original,
        current.text,
      );
      if (result === "conflict") {
        update(id, { ...current, status: "conflict" });
        return;
      }
      update(id, { ...current, original: current.text, status: "editing" });
      useWorkspaceMutationCounter.getState().bump();
      for (const key of [
        "file_changes",
        "file_diff",
        "workspace-file-content",
      ]) {
        void queries.invalidateQueries({ queryKey: [key] });
      }
    } catch {
      update(id, { ...current, status: "error" });
    }
  }
  return (
    <>
      <div className="flex items-center gap-3 border-b border-border px-3 py-1.5 text-xs">
        <span className="min-w-0 flex-1 truncate" title={target.path}>
          {dirty && (
            <span
              aria-label={t(I18nKey.AUTOMATION_SETUP$UNSAVED_CHANGES)}
              className="mr-2 inline-block size-2 rounded-full bg-contrast"
            />
          )}
          {target.path}
        </span>
        <button
          type="button"
          disabled={saving}
          onClick={() => {
            if (
              closeFileDraft(
                id,
                t(I18nKey.AUTOMATIONS$DETAIL$KV_DISCARD_PROMPT),
              )
            ) {
              useWorkspaceMutationCounter.getState().bump();
            }
          }}
          className="cursor-pointer text-muted hover:text-foreground"
        >
          {t(
            dirty
              ? I18nKey.AUTOMATIONS$DETAIL$KV_DISCARD
              : I18nKey.BUTTON$CANCEL,
          )}
        </button>
        <button
          type="button"
          data-testid="files-tab-save"
          disabled={!dirty || saving}
          onClick={save}
          className="rounded-md bg-contrast px-3 py-1 text-canvas-base disabled:opacity-50 cursor-pointer"
        >
          {t(I18nKey.BUTTON$SAVE)}
        </button>
      </div>
      {(status === "error" || status === "conflict") && (
        <div className="p-2 text-sm" role="alert">
          {t(
            status === "error"
              ? I18nKey.AUTOMATION_SETUP$SAVE_FAILED
              : I18nKey.FILES$EDIT_CONFLICT,
          )}
        </div>
      )}
      <div className="min-h-0 flex-1">
        <Editor
          value={text}
          language={getLanguageFromPath(target.path)}
          theme={COLOR_THEMES[theme].appearance === "light" ? "vs" : "vs-dark"}
          options={{
            ariaLabel: target.path,
            readOnly: saving,
            automaticLayout: true,
            minimap: { enabled: false },
            fontSize: 13,
            scrollBeyondLastLine: false,
            wordWrap: "on",
            lineNumbersMinChars: 3,
          }}
          onMount={(editor, monaco) => {
            editor.addCommand(
              monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS,
              () => void save(),
            );
            editor.focus();
          }}
          onChange={(value) => {
            if (value !== undefined && !saving)
              update(id, { ...draft, text: value });
          }}
        />
      </div>
    </>
  );
}
