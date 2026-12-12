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

import { useColorTheme } from "#/hooks/use-color-theme";
import { COLOR_THEMES } from "#/themes/color-themes";

import { getLanguageFromPath } from "#/utils/get-language-from-path";
import { type Draft, saveFileDraft, useFileDrafts } from "./use-file-drafts";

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

export default function WorkspaceEditor({
  id,
  source,
}: {
  id: string;
  source: Draft;
}) {
  const theme = useColorTheme();
  const queries = useQueryClient();
  const { target, text, status } = source;
  const saving = status === "saving";
  return (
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
            () => void saveFileDraft(id, queries),
          );
          editor.focus();
        }}
        onChange={(value) => {
          if (value === undefined || saving) return;
          const { files, update } = useFileDrafts.getState();
          const current = files.get(id) ?? source;
          if (current.status === "saving") return;
          update(
            id,
            value === current.original
              ? null
              : { ...current, text: value, status: "editing" },
          );
        }}
      />
    </div>
  );
}
