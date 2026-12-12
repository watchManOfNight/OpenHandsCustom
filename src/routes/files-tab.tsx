import { Save, Undo2 } from "lucide-react";
import { FileDraftDialog } from "#/components/features/files-tab/file-draft-dialog";
import { isMarkdownFilePath } from "#/utils/is-markdown-file-path";
import { getActiveBackend } from "#/api/backend-registry/active-store";
import { isWorkspaceRelativePath } from "#/api/save-workspace-text";
import {
  type Draft,
  saveFileDraft,
  useFileDrafts,
} from "#/components/features/files-tab/use-file-drafts";
import {
  type CSSProperties,
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useQueryClient } from "@tanstack/react-query";

import { NoFileSelectedMessage } from "#/components/features/files-tab/no-file-selected-message";
import { I18nKey } from "#/i18n/declaration";
import { useFilesTabStore } from "#/stores/files-tab-store";
import { useWorkspaceFiles } from "#/hooks/query/use-workspace-files";
import { useWorkspaceFileContent } from "#/hooks/query/use-workspace-file-content";
import { useAutoRefreshFilesOnEdit } from "#/hooks/use-auto-refresh-files-on-edit";
import { useDownloadWorkspaceFile } from "#/hooks/use-download-workspace-file";
import { useOptionalConversationId } from "#/hooks/use-conversation-id";
import { useResizableDrawerWidth } from "#/hooks/use-resizable-drawer-width";
import {
  getConversationState,
  useConversationLocalStorageState,
} from "#/utils/conversation-local-storage";
import {
  useWorkspacePreviewVersion,
  useWorkspaceMutationCounter,
  withWorkspaceCacheBuster,
} from "#/stores/use-workspace-mutation-counter";
import { FileQuickRow } from "#/components/features/files-tab/file-quick-row";
import { FileTreeView } from "#/components/features/files-tab/file-tree-view";
import { FileContentViewer } from "#/components/features/files-tab/file-content-viewer";
import { SegmentedToggle } from "#/components/features/files-tab/segmented-toggle";
import { WorkspacePath } from "#/components/features/files-tab/workspace-path";
import { WorkspaceFileDiscoverySettings } from "#/components/features/files-tab/workspace-file-discovery-settings";
import type { ViewMode } from "#/components/features/files-tab/view-mode";
import {
  FILES_TAB_TREE_DEFAULT_WIDTH_PX,
  FILES_TAB_TREE_MAX_WIDTH_PX,
  FILES_TAB_TREE_MIN_WIDTH_PX,
  FILES_TAB_TREE_RESIZE_HANDLE_TEST_ID,
  FILES_TAB_TREE_WIDTH_STORAGE_KEY,
} from "#/components/features/files-tab/files-tab-tree.constants";
import { ResizeHandle } from "#/components/ui/resize-handle";
import RefreshIcon from "#/icons/u-refresh.svg?react";
import LinkExternalIcon from "#/icons/link-external.svg?react";
import DownloadIcon from "#/icons/u-download.svg?react";
import { useActiveConversation } from "#/hooks/query/use-active-conversation";

// Keystrokes change draft state, but not the workspace tree.
const MemoizedFileTree = memo(FileTreeView);
const WorkspaceEditor = lazy(
  () => import("#/components/features/files-tab/workspace-editor"),
);

/**
 * Workspace file browser. Diff/Commits live in the sibling Commits
 * conversation tab — this surface is only the file tree / content viewer.
 */
function FilesTab() {
  const { t } = useTranslation("openhands");

  // Keep the list / content caches fresh as the agent writes files.
  useAutoRefreshFilesOnEdit();

  const { data: activeConversation } = useActiveConversation();
  const workspacePath = activeConversation?.workspace?.working_dir;

  const { conversationId } = useOptionalConversationId();
  const {
    state: persistedState,
    setFilesTabContentViewMode,
    setFilesTabTreeVisible,
  } = useConversationLocalStorageState(conversationId ?? "");

  const isTreeVisible = persistedState.filesTabTreeVisible ?? true;
  const toggleTreeVisible = useCallback(() => {
    setFilesTabTreeVisible?.(!isTreeVisible);
  }, [isTreeVisible, setFilesTabTreeVisible]);

  const treeLayoutRef = useRef<HTMLDivElement>(null);
  const {
    drawerWidth: treeWidth,
    isDragging: isTreeResizing,
    handleMouseDown: handleTreeResizeMouseDown,
  } = useResizableDrawerWidth({
    containerRef: treeLayoutRef,
    defaultWidth: FILES_TAB_TREE_DEFAULT_WIDTH_PX,
    minWidth: FILES_TAB_TREE_MIN_WIDTH_PX,
    maxWidth: FILES_TAB_TREE_MAX_WIDTH_PX,
    storageKey: FILES_TAB_TREE_WIDTH_STORAGE_KEY,
    enabled: isTreeVisible,
    edge: "left",
  });

  const filesQuery = useWorkspaceFiles();
  const paths = useMemo(() => filesQuery.data ?? [], [filesQuery.data]);

  const storedSelectedPath = useFilesTabStore((s) => s.selectedPath);
  const selectedConversationId = useFilesTabStore(
    (s) => s.selectedConversationId,
  );
  const openPaths = useFilesTabStore((s) => s.openPaths);
  const setSelectedPath = useFilesTabStore((s) => s.setSelectedPath);
  const closeOpenPath = useFilesTabStore((s) => s.closeOpenPath);
  const hydrateForConversation = useFilesTabStore(
    (s) => s.hydrateForConversation,
  );

  // A selection is scoped to the conversation it was made in. Ignore a path
  // that belongs to a different conversation so we never try to open a file
  // that only exists in the previous conversation's workspace (issue #1350).
  const selectedPath =
    selectedConversationId === conversationId ? storedSelectedPath : null;
  const conversationOpenPaths =
    selectedConversationId === conversationId ? openPaths : [];

  // Tag every selection with the active conversation so it can't leak into
  // the next one. Opening a path also appends it to the tab strip.
  const handleSelectFile = useCallback(
    (path: string) => setSelectedPath(path, conversationId),
    [conversationId, setSelectedPath],
  );

  // Pre-fetch the selected file's content here too so the toolbar's
  // "open in new window" link can reach for its `staticUrl`. react-query
  // dedupes against `FileContentViewer`'s identical call, so this costs
  // nothing extra.
  const selectedFileContent = useWorkspaceFileContent(selectedPath);
  const mutationCounter = useWorkspacePreviewVersion();
  const bumpWorkspaceMutationCounter = useWorkspaceMutationCounter(
    (state) => state.bump,
  );
  // Cloud backends return the file as a `data:` URL, which browsers refuse to
  // open as a top-level page. Open the decoded text from a same-origin blob
  // instead, typed `text/plain` so an HTML or SVG file shows its source rather
  // than running script in the canvas origin.
  const selectedFile = selectedFileContent.data;
  const { backend } = getActiveBackend();
  const draftId = (path: string | null) =>
    JSON.stringify([
      backend.id,
      backend.connectionRevision,
      conversationId,
      workspacePath,
      path,
    ]);
  const editorId = draftId(selectedPath);
  const drafts = useFileDrafts((s) => s.files);
  const draft = drafts.get(editorId);
  const [sourceIds, setSourceIds] = useState(() => new Set<string>());
  const [dialog, setDialog] = useState<{
    path: string;
    id: string;
    action: "close" | "discard";
  } | null>(null);
  const pending = dialog ? drafts.get(dialog.id) : undefined;
  const showDialog = dialog && pending && dialog.id === draftId(dialog.path);
  const isDataUrl = selectedFile?.staticUrl.startsWith("data:") ?? false;
  const source: Draft | undefined =
    draft ??
    (backend.kind === "local" &&
    conversationId &&
    activeConversation?.id === conversationId &&
    workspacePath &&
    selectedPath &&
    isWorkspaceRelativePath(selectedPath) &&
    selectedFile?.kind === "text" &&
    selectedFile.text !== null &&
    !isDataUrl
      ? {
          target: {
            conversationId,
            workingDir: workspacePath,
            path: selectedPath,
            conversationUrl: activeConversation.conversation_url,
            sessionApiKey: activeConversation.session_api_key,
          },
          text: selectedFile.text,
          original: selectedFile.text,
          status: "editing",
        }
      : undefined);
  const previewable =
    selectedPath &&
    (isMarkdownFilePath(selectedPath) || /\.html?$/i.test(selectedPath));
  const editing = source && (!previewable || sourceIds.has(editorId));
  const contentViewMode = source
    ? editing
      ? "plain"
      : "rich"
    : persistedState.filesTabContentViewMode;
  function setSource(id: string, show: boolean) {
    setSourceIds((previous) => {
      const next = new Set(previous);
      if (show) next.add(id);
      else next.delete(id);
      return next;
    });
  }
  function finishClose(path: string, id: string) {
    setDialog(null);
    setSource(id, false);
    if (useFilesTabStore.getState().selectedConversationId === conversationId)
      closeOpenPath(path);
  }
  function requestClose(path: string) {
    const id = draftId(path);
    const file = drafts.get(id);
    if (!file) finishClose(path, id);
    else if (file.status !== "saving") setDialog({ path, id, action: "close" });
  }
  function errorMessage(file?: Draft) {
    if (file?.status === "conflict") return t(I18nKey.FILES$EDIT_CONFLICT);
    if (file?.status === "error")
      return t(I18nKey.AUTOMATION_SETUP$SAVE_FAILED);
    return null;
  }
  const blobText = isDataUrl ? (selectedFile?.text ?? null) : null;
  const [selectedFileBlobUrl, setSelectedFileBlobUrl] = useState<string | null>(
    null,
  );
  useEffect(() => {
    if (blobText === null) return undefined;
    const url = URL.createObjectURL(
      new Blob([blobText], { type: "text/plain;charset=utf-8" }),
    );
    setSelectedFileBlobUrl(url);
    return () => {
      URL.revokeObjectURL(url);
      setSelectedFileBlobUrl(null);
    };
  }, [blobText]);
  const selectedFileStaticUrl = isDataUrl
    ? selectedFileBlobUrl
    : withWorkspaceCacheBuster(
        selectedFile?.staticUrl ?? null,
        mutationCounter,
      );
  const download = useDownloadWorkspaceFile();
  // Cloud backends hand the file back as UTF-8 text, so a Cloud file without
  // decoded text (image, PDF, binary) can't be saved faithfully until
  // OHE-3631 lands: offer no download for it, like the new-window link.
  const downloadableFile =
    selectedFile && (!isDataUrl || selectedFile.text !== null)
      ? selectedFile
      : null;

  // Restore open tabs / selection from conversation-scoped localStorage on
  // mount and when switching conversations (survives a full page refresh).
  // Read localStorage directly — the React hook mirror can briefly hold the
  // previous conversation's state until its sync effect runs.
  useEffect(() => {
    if (!conversationId) return;
    if (selectedConversationId === conversationId) return;
    const persisted = getConversationState(conversationId);
    hydrateForConversation(
      conversationId,
      persisted.filesTabOpenPaths ?? [],
      persisted.filesTabSelectedPath ?? null,
    );
  }, [conversationId, selectedConversationId, hydrateForConversation]);

  const queryClient = useQueryClient();
  const [isRefreshing, setIsRefreshing] = useState(false);
  const refreshFiles = async () => {
    setIsRefreshing(true);
    // Bumping the counter re-keys every `workspace-file-content` query, so
    // the open file refetches, and gives the rich preview's <iframe>/<img> a
    // new `?v=` URL: the only way to make them skip a cached response.
    bumpWorkspaceMutationCounter();
    try {
      await queryClient.invalidateQueries({ queryKey: ["workspace-files"] });
    } finally {
      setIsRefreshing(false);
    }
  };

  const quickRowActions = (
    <>
      <WorkspaceFileDiscoverySettings workingDir={workspacePath?.trim()} />
      <button
        type="button"
        onClick={refreshFiles}
        disabled={isRefreshing}
        aria-label={t(I18nKey.FILES$REFRESH)}
        title={t(I18nKey.FILES$REFRESH)}
        data-testid="files-tab-refresh"
        className="flex items-center justify-center w-6.5 py-1 rounded-file-action hover:enabled:bg-interactive-hover cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
      >
        <RefreshIcon
          width={12.75}
          height={15}
          color="var(--oh-contrast)"
          className={isRefreshing ? "animate-spin" : ""}
        />
      </button>
    </>
  );

  return (
    <main
      className="h-full w-full flex flex-col items-stretch"
      data-testid="files-tab"
    >
      <WorkspacePath path={workspacePath} />
      {filesQuery.isTruncated && (
        <p
          role="status"
          className="border-b border-border px-3 py-2 text-xs text-muted"
        >
          {t(I18nKey.FILES$DISCOVERY_TRUNCATED, { count: paths.length })}
        </p>
      )}
      {filesQuery.isLoading ? (
        <div className="flex flex-1 items-center justify-center text-sm text-muted">
          {t(I18nKey.FILES$LOADING_FILES)}
        </div>
      ) : (
        <>
          <FileQuickRow
            openPaths={conversationOpenPaths}
            selectedPath={selectedPath}
            onSelectFile={handleSelectFile}
            isDirty={(path) => drafts.has(draftId(path))}
            onCloseFile={requestClose}
            isTreeVisible={isTreeVisible}
            onToggleTree={toggleTreeVisible}
            actions={quickRowActions}
          />
          <div ref={treeLayoutRef} className="flex h-full min-h-0 flex-1">
            {isTreeVisible && (
              <>
                <aside
                  className="w-(--files-tab-tree-width) shrink-0 border-r border-border overflow-y-auto custom-scrollbar-always"
                  data-testid="files-tab-tree"
                  style={
                    {
                      "--files-tab-tree-width": `${treeWidth}px`,
                    } as CSSProperties
                  }
                >
                  <MemoizedFileTree
                    paths={paths}
                    selectedPath={selectedPath}
                    onSelectFile={handleSelectFile}
                  />
                </aside>
                <ResizeHandle
                  testId={FILES_TAB_TREE_RESIZE_HANDLE_TEST_ID}
                  onMouseDown={handleTreeResizeMouseDown}
                  isDragging={isTreeResizing}
                />
              </>
            )}
            <section
              className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
              data-testid="files-tab-content"
            >
              {selectedPath ? (
                <>
                  <div className="flex items-center gap-3 px-3 py-1.5 border-b border-border">
                    {(!source || previewable) && (
                      <SegmentedToggle<ViewMode>
                        ariaLabel={t(
                          source ? I18nKey.FILES$PREVIEW : I18nKey.FILES$RICH,
                        )}
                        testId="files-tab-content-mode-toggle"
                        value={contentViewMode}
                        options={[
                          {
                            value: "rich",
                            label: t(
                              source
                                ? I18nKey.FILES$PREVIEW
                                : I18nKey.FILES$RICH,
                            ),
                          },
                          {
                            value: "plain",
                            label: t(
                              source
                                ? I18nKey.BUTTON$EDIT
                                : I18nKey.FILES$PLAIN,
                            ),
                          },
                        ]}
                        onChange={
                          source
                            ? (mode) => setSource(editorId, mode === "plain")
                            : setFilesTabContentViewMode
                        }
                      />
                    )}
                    {source && !previewable && (
                      <span
                        className="truncate text-xs text-muted"
                        title={selectedPath}
                      >
                        {selectedPath}
                      </span>
                    )}
                    <div className="ml-auto flex items-center gap-1">
                      {draft && (
                        <>
                          <button
                            type="button"
                            data-testid="files-tab-save"
                            aria-label={t(I18nKey.BUTTON$SAVE)}
                            title={t(I18nKey.BUTTON$SAVE)}
                            disabled={draft.status === "saving"}
                            onClick={() =>
                              void saveFileDraft(editorId, queryClient)
                            }
                            className="cursor-pointer rounded-md p-1 text-contrast hover:bg-interactive-hover disabled:opacity-50"
                          >
                            <Save size={15} />
                          </button>
                          <button
                            type="button"
                            data-testid="files-tab-discard"
                            aria-label={t(
                              I18nKey.AUTOMATIONS$DETAIL$KV_DISCARD,
                            )}
                            title={t(I18nKey.AUTOMATIONS$DETAIL$KV_DISCARD)}
                            disabled={draft.status === "saving"}
                            onClick={() =>
                              setDialog({
                                path: selectedPath,
                                id: editorId,
                                action: "discard",
                              })
                            }
                            className="cursor-pointer rounded-md p-1 text-contrast hover:bg-interactive-hover disabled:opacity-50"
                          >
                            <Undo2 size={15} />
                          </button>
                        </>
                      )}
                      {downloadableFile ? (
                        <button
                          type="button"
                          onClick={() => download.mutate(downloadableFile)}
                          disabled={download.isPending}
                          aria-label={t(I18nKey.FILES$DOWNLOAD)}
                          title={t(I18nKey.FILES$DOWNLOAD)}
                          data-testid="files-tab-download"
                          className="flex items-center justify-center w-6.5 py-1 rounded-file-action hover:enabled:bg-interactive-hover cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed text-contrast"
                        >
                          <DownloadIcon width={14} height={14} />
                        </button>
                      ) : null}
                      {selectedFileStaticUrl ? (
                        <a
                          href={selectedFileStaticUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={t(I18nKey.FILES$OPEN_IN_NEW_WINDOW)}
                          title={t(I18nKey.FILES$OPEN_IN_NEW_WINDOW)}
                          data-testid="files-tab-open-in-new-window"
                          className="flex items-center justify-center w-6.5 py-1 rounded-file-action hover:bg-interactive-hover cursor-pointer text-contrast"
                        >
                          <LinkExternalIcon width={14} height={14} />
                        </a>
                      ) : null}
                    </div>
                  </div>
                  {!showDialog && errorMessage(draft) && (
                    <p role="alert" className="p-2 text-sm text-danger">
                      {errorMessage(draft)}
                    </p>
                  )}
                  {editing && source ? (
                    <Suspense fallback={t(I18nKey.FILES$LOADING_FILES)}>
                      <WorkspaceEditor
                        key={editorId}
                        id={editorId}
                        source={source}
                      />
                    </Suspense>
                  ) : (
                    <FileContentViewer
                      path={selectedPath}
                      viewMode={contentViewMode}
                      draftText={draft?.text}
                    />
                  )}
                </>
              ) : (
                <NoFileSelectedMessage />
              )}
            </section>
          </div>
        </>
      )}
      {showDialog && (
        <FileDraftDialog
          path={dialog.path}
          error={dialog.action === "close" ? errorMessage(pending) : null}
          saving={pending.status === "saving"}
          onCancel={() => setDialog(null)}
          onDiscard={() => {
            useFileDrafts.getState().update(dialog.id, null);
            if (dialog.action === "close") finishClose(dialog.path, dialog.id);
            else {
              setDialog(null);
              // Refetch instead of restoring a stale baseline after an agent edit.
              bumpWorkspaceMutationCounter();
            }
          }}
          onSave={
            dialog.action === "close"
              ? async () => {
                  if (await saveFileDraft(dialog.id, queryClient))
                    finishClose(dialog.path, dialog.id);
                }
              : undefined
          }
        />
      )}
    </main>
  );
}

export default FilesTab;
