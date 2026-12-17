import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Trans, useTranslation } from "react-i18next";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  can,
  foldTr,
  viewerFor,
  viewerPath,
  reportModuleEnabled,
  resolveModules,
  searchFilterCount,
  type CompanyDto,
  type DocSearchParams,
  type EffectiveAttributeDto,
  type FileDto,
  type SavedSearchDto,
  type SearchResultDto,
  type WorkTypeDto,
} from "@sitekeep/shared";
import { useLabel } from "../../i18n";
import { api, formatDate, formatSize } from "../../shared/api/api";
import { worksApi } from "../../shared/api/api-works";
import { CreateWorkDialog } from "../works/components/CreateWorkDialog";
import { documentsApi } from "./api";
import { useLoad, useProject } from "../../app/context/project";
import { Dialog } from "../../shared/ui/Dialog";
import { FolderTree } from "./components/FolderTree";
import { SiteReview } from "./components/SiteReview";
import { UploadDialog } from "./components/UploadDialog";
import { CodeChips } from "./components/cde/CodeChips";
import { FileDrawer } from "./components/FileDrawer";
import { VersionHistoryDrawer } from "./components/VersionHistoryDrawer";
import { Icon } from "../../shared/ui/Icon";
import { LoadingSpinner } from "../../shared/ui/LoadingIndicator";
import { PermissionsDialog } from "./components/PermissionsDialog";
import { FolderSettingsDialog } from "./components/FolderSettingsDialog";
import { StartReviewDialog } from "./components/StartReviewDialog";
import { CdeStatusBadge, nextReviewStep, stateOfPath, stepLabelKey, useCdeFlow } from "./components/cde/CdeTransitions";
import { ApprovalBadge } from "./components/ApprovalBadge";
import { reportBuilderUrl } from "./components/ReportShortcut";
import { DocsCards } from "./components/DocsCards";
import { MoreMenu } from "../../shared/ui/MoreMenu";
import { ContextMenu, type ContextMenuItem } from "../../shared/ui/ContextMenu";
import { showToast } from "../../shared/ui/Toast";
import { EmptyState, type EmptyAction } from "../../shared/ui/EmptyState";
import { useAsk } from "../../shared/ui/Ask";
import { useNarrowLayout } from "../../shared/ui/RecordCards";
import { docsMoreItems, type DocsMoreKey } from "./docs-phone";
import { rememberDocsFolder } from "../../shared/lib/remember";
import { AutodeskDocuments } from "./AutodeskDocuments";
import { ColumnHeader, nextSort, sortFiles, sortFolders, useColumnWidths, type DocsSort, type SortKey } from "./DocsGrid";
import { DocsSearchResults, type ResultScope } from "./DocsSearchResults";
import { SearchPanel, scopeOf } from "./search/SearchPanel";
import { SavedSearchTree } from "./search/SavedSearchTree";
import { FilterChips } from "./search/FilterChips";
import { QuickAccess } from "./QuickAccess";
import type { QuickFileDto } from "@sitekeep/shared";
import { readRecent, rememberRecent } from "./search/recent";
import { DescriptionCell, DerivativeBadge, FilterRow, FolderRow, PhoneFilters, iconFor } from "./DocsTableParts";
import { NewFolderDialog } from "./NewFolderDialog";
import { ShareDialog, type ShareFile } from "./components/ShareDialog";
import { SecurityClassBadge, useSecurityClasses } from "./components/SecurityClass";
import { collectFromEntries, collectFromInput, entriesOfDrop, MAX_FOLDER_FILES } from "./upload-tree";
import { BulkTransferDialog } from "./components/BulkTransferDialog";
import { BulkAttributesDialog } from "./components/BulkAttributesDialog";
import { ColumnChooser } from "../../shared/ui/ColumnChooser";
import "./docs-polish.css";

/** Whether the Durum cell already shows a conversion status for this file. */
function showsDerivative(f: FileDto): boolean {
  return f.latest.derivativeStatus !== "none" && ["ifc", "none"].includes(viewerFor(f.name).kind);
}

const DOCS_TREE_WIDTH_KEY = "cde.docs.treeWidth";
const DOCS_TREE_COLLAPSED_KEY = "cde.docs.treeCollapsed";
const MIN_TREE_WIDTH = 190;
const MAX_TREE_WIDTH = 520;
/** Search results per page. */
const SEARCH_PAGE = 50;

export function DocsPage() {
  const { t } = useTranslation(["documents", "common", "cde"]);
  const label = useLabel();
  const project = useProject();
  const securityClasses = useSecurityClasses(project.id);
  const { fid } = useParams();
  const folderId = fid ?? project.rootFolderId;
  const navigate = useNavigate();
  const [treeVersion, setTreeVersion] = useState(0);
  const { data: folder, error: folderError, reload: reloadFolder } = useLoad(
    () => documentsApi.folder(project.id, folderId),
    [project.id, folderId],
  );
  const { data: contents, error, reload } = useLoad(() => documentsApi.contents(project.id, folderId), [project.id, folderId]);
  const { data: attrDefs } = useLoad(() => documentsApi.folderAttributes(project.id, folderId), [project.id, folderId, treeVersion]);
  const defs = useMemo(() => attrDefs ?? [], [attrDefs]);
  const { data: approvals, reload: reloadApprovals } = useLoad(
    () => documentsApi.folderApprovals(project.id, folderId),
    [project.id, folderId],
  );
  const { data: settings, reload: reloadSettings } = useLoad(
    () => documentsApi.folderSettings(project.id, folderId),
    [project.id, folderId],
  );
  const approvalByVersion = new Map(approvals?.map((x) => [x.versionId, x]));
  const [searchParams, setSearchParams] = useSearchParams();
  const [selected, setSelected] = useState<string | null>(searchParams.get("file"));
  const [versionHistoryFile, setVersionHistoryFile] = useState<string | null>(null);
  const [pending, setPending] = useState<File[] | null>(null);
  const [dialog, setDialog] = useState<"newFolder" | "permissions" | "settings" | "review" | "transition" | null>(null);
  const [dragging, setDragging] = useState(false);
  const [treeWidth, setTreeWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(DOCS_TREE_WIDTH_KEY));
      return Number.isFinite(saved) && saved >= MIN_TREE_WIDTH && saved <= MAX_TREE_WIDTH ? saved : 280;
    } catch {
      return 280;
    }
  });
  const [treeCollapsed, setTreeCollapsed] = useState(() => {
    try {
      return localStorage.getItem(DOCS_TREE_COLLAPSED_KEY) === "1";
    } catch {
      return false;
    }
  });
  const { confirm, prompt } = useAsk();
  // Row menu of a file: opened by the row's "⋮" button or a right-click on the row.
  const [rowMenu, setRowMenu] = useState<{ file: FileDto; x: number; y: number } | null>(null);
  const closeRowMenu = useCallback(() => setRowMenu(null), []);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [showFilters, setShowFilters] = useState(false);
  const [searchText, setSearchText] = useState("");
  // The search panel's parameters (draft) and the search shown (docs/features/DOCUMENT_SEARCH.md).
  const [draft, setDraft] = useState<DocSearchParams>({});
  const searchInFolder = !!draft.folderId;
  const [search, setSearch] = useState<DocSearchParams | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelUsed, setPanelUsed] = useState(false);
  const [panelTab, setPanelTab] = useState<"search" | "saved">("search");
  const [recent, setRecent] = useState<DocSearchParams[]>(() => readRecent(project.id));
  const [activeSaved, setActiveSaved] = useState<string | null>(null);
  const [transmittal, setTransmittal] = useState<{ types: WorkTypeDto[]; companies: CompanyDto[] } | null>(null);
  const [searchResult, setSearchResult] = useState<SearchResultDto | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [zipError, setZipError] = useState<string | null>(null);
  const [share, setShare] = useState<{ files: ShareFile[]; mode: "members" | "external" | "recipients" } | null>(null);
  const [bulkDialog, setBulkDialog] = useState<{
    kind: "move" | "copy" | "attributes";
    fileIds: string[];
    /** Search results: the attributes of each file's own folder. */
    defsByFile?: Record<string, EffectiveAttributeDto[]>;
  } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [bulkDeleteBusy, setBulkDeleteBusy] = useState(false);
  const [bulkDeleteError, setBulkDeleteError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  // Folder upload: the "Klasör" input and the Yükle menu.
  const folderInput = useRef<HTMLInputElement | null>(null);
  const [uploadMenu, setUploadMenu] = useState(false);
  const canPickFolder = typeof document !== "undefined" && "webkitdirectory" in document.createElement("input");
  const dragDepth = useRef(0);
  // On-demand folders (project templates): created when the first file arrives.
  const virtualInput = useRef<HTMLInputElement>(null);
  const [virtualTarget, setVirtualTarget] = useState<string | null>(null);
  const [pendingFor, setPendingFor] = useState<{ folderId: string; files: File[] } | null>(null);
  const [virtualError, setVirtualError] = useState<string | null>(null);
  const modules = project.modules ?? resolveModules(null);
  // From "+ Yeni": ?yukle=1 opens the file picker, ?inceleme=1 explains how to start a review.
  const [hint, setHint] = useState<"yukle" | "inceleme" | null>(() =>
    searchParams.get("yukle") ? "yukle" : searchParams.get("inceleme") ? "inceleme" : null,
  );
  const askedUpload = useRef(!!searchParams.get("yukle"));
  const phone = useNarrowLayout();
  // Phones: the cards show checkboxes only in "Seç" mode (Diğer menu); "+ Yeni → İnceleme" starts in it.
  const [selecting, setSelecting] = useState(() => !!searchParams.get("inceleme"));

  useEffect(() => {
    try {
      localStorage.setItem(DOCS_TREE_WIDTH_KEY, String(treeWidth));
      localStorage.setItem(DOCS_TREE_COLLAPSED_KEY, treeCollapsed ? "1" : "0");
    } catch {
      // Resizing and collapsing still work when browser storage is unavailable.
    }
  }, [treeWidth, treeCollapsed]);

  // Dokümanlar in the menu opens the last folder next time (per project, this browser).
  useEffect(() => {
    if (folder?.id === folderId) rememberDocsFolder(project.id, fid ?? null);
  }, [folder, folderId, fid, project.id]);
  useEffect(() => {
    if (folderError) rememberDocsFolder(project.id, null);
  }, [folderError, project.id]);

  // The Yükle menu closes on a click elsewhere and on Escape.
  useEffect(() => {
    if (!uploadMenu) return;
    const away = (e: globalThis.PointerEvent) => {
      if (!(e.target as HTMLElement).closest?.(".upload-menu")) setUploadMenu(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setUploadMenu(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [uploadMenu]);

  const refreshAll = useCallback(() => {
    reload();
    reloadFolder();
    reloadSettings();
    setTreeVersion((v) => v + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reload, reloadFolder]);

  // Files picked for an on-demand folder open the upload dialog once that folder is loaded.
  useEffect(() => {
    if (pendingFor && folder?.id === pendingFor.folderId) {
      setPending(pendingFor.files);
      setPendingFor(null);
    }
  }, [folder, pendingFor]);

  async function materialize(name: string, files?: File[]) {
    setVirtualError(null);
    try {
      const r = await documentsApi.materializeFolder(project.id, folderId, [name]);
      setTreeVersion((v) => v + 1);
      if (files?.length) setPendingFor({ folderId: r.folder.id, files });
      navigate(`/projects/${project.id}/files/${r.folder.id}`);
    } catch (e) {
      setVirtualError((e as Error).message);
    }
  }

  // Poll while IFC conversions are running.
  useEffect(() => {
    const busy = contents?.files.some((f) => ["pending", "processing"].includes(f.latest.derivativeStatus));
    if (!busy) return;
    const timer = setTimeout(reload, 3000);
    return () => clearTimeout(timer);
  }, [contents, reload]);

  // Opening a folder resets the selection; "?file=" (from search results) opens that file.
  useEffect(() => {
    setSelected(searchParams.get("file"));
    setChecked(new Set());
    setFilters({});
    setSearch(null);
    setActiveSaved(null);
    setSearchText("");
    // "This folder" follows the folder that is open.
    // Filters set in the panel without a search belong to the folder that was left: the "1" badge must not follow.
    setDraft((d) => (d.folderId ? { folderId } : {}));
    setRowMenu(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folderId]);

  useEffect(() => {
    if (!search) {
      setSearchResult(null);
      return;
    }
    let alive = true;
    setSearchResult(null);
    setSearchError(null);
    documentsApi.search(project.id, { ...search, limit: SEARCH_PAGE }).then(
      (r) => alive && setSearchResult(r),
      (e: Error) => alive && setSearchError(e.message),
    );
    return () => {
      alive = false;
    };
  }, [project.id, search]);

  // Saved searches (tree node and panel tab); people, companies and attributes once the panel is used.
  const { data: savedSearches, reload: reloadSaved } = useLoad(() => documentsApi.savedSearches(project.id), [project.id]);
  const { data: panelLists } = useLoad(
    () =>
      panelUsed
        ? Promise.all([
            documentsApi.attributeDefinitions(project.id),
            api.members(project.id).catch(() => []),
            api.projectCompanies(project.id).catch(() => []),
          ])
        : Promise.resolve(null),
    [project.id, panelUsed],
  );

  /** Names for the uploader and company tags above the results. */
  const chipNames = useMemo(
    () => new Map<string, string>([...(panelLists?.[1] ?? []).map((m) => [m.userId ?? "", m.name] as [string, string]), ...(panelLists?.[2] ?? []).map((c) => [c.id, c.name] as [string, string])]),
    [panelLists],
  );

  /** Runs a search: shows the results, remembers it among the last five. */
  function runSearch(params: DocSearchParams, savedId: string | null = null) {
    const next = { ...params, offset: undefined, limit: undefined };
    if (next.uploadedBy?.length || next.companies?.length) setPanelUsed(true);
    setChecked(new Set());
    setSearch(next);
    setDraft(next);
    setSearchText(next.q ?? "");
    setActiveSaved(savedId);
    setRecent(rememberRecent(project.id, next));
    if (phone) setPanelOpen(false);
  }

  function runSaved(s: SavedSearchDto) {
    runSearch(s.params, s.id);
  }

  // A link to a saved search (?arama=<id>, "Bağlantıyı Kopyala"): runs it once the list is loaded.
  // A search the reader cannot see is not in their list: nothing happens.
  const linkedSaved = searchParams.get("arama");
  useEffect(() => {
    if (!linkedSaved || !savedSearches) return;
    const s = savedSearches.find((x) => x.id === linkedSaved);
    if (s) runSaved(s);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linkedSaved, savedSearches]);

  function openPanel(tab: "search" | "saved" = "search") {
    setPanelUsed(true);
    setPanelTab(tab);
    setPanelOpen(true);
    setSelected(null);
  }

  const visibleFiles = useMemo(() => {
    const active = Object.entries(filters).filter(([, v]) => v.trim());
    const all = contents?.files ?? [];
    if (!active.length) return all;
    return all.filter((f) =>
      active.every(([key, value]) => {
        if (key === "__name") return foldTr(f.name).includes(foldTr(value));
        if (key === "__description") return foldTr(f.description ?? "").includes(foldTr(value));
        const def = defs.find((d) => d.name === key);
        const v = f.attributes[key] ?? "";
        return def?.type === "list" ? v === value : foldTr(v).includes(foldTr(value));
      }),
    );
  }, [contents, filters, defs]);
  const [sort, setSort] = useState<DocsSort>({ key: "name", dir: "asc" });
  const sortedFiles = useMemo(() => sortFiles(visibleFiles, sort), [visibleFiles, sort]);
  const sortedFolders = useMemo(() => sortFolders(contents?.folders ?? [], sort), [contents, sort]);
  const { width: colWidth, resize: resizeColumn, shown: colShown, toggle: toggleColumn, reset: resetColumns } = useColumnWidths();
  const allColumnKeys = [
    "check",
    "name",
    "description",
    "version",
    ...defs.map((d) => `attr:${d.id}`),
    "size",
    "user",
    "date",
    "approval",
    "status",
  ];
  const columnKeys = allColumnKeys.filter(colShown);
  const chooserColumns = [
    { key: "description", label: t("common:fields.description") },
    { key: "version", label: t("columns.version") },
    ...defs.map((d) => ({ key: `attr:${d.id}`, label: d.name })),
    { key: "size", label: t("common:fields.size") },
    { key: "user", label: t("page.columns.lastUploader") },
    { key: "date", label: t("common:fields.date") },
    { key: "approval", label: t("page.columns.approval") },
    { key: "status", label: t("common:fields.status") },
  ];
  const headerProps = (key: string) => ({
    sort,
    onSort: (k: SortKey) => setSort((s) => nextSort(s, k)),
    width: colWidth(key),
    onResize: (w: number | null) => resizeColumn(key, w),
  });

  const level = folder?.myLevel ?? "none";
  const canManage = can(level, "manage");
  const canEdit = can(level, "edit");
  const gated = !!settings?.gated;
  // Move / Copy / Attributes of the selection: the server decides per file (permissions, naming, ISO rules).
  const canBulkEdit = search ? true : canEdit;
  const canUpload = !!folder?.canUpload && !gated;
  // Phones: everything but search and "Yükle" sits in the "Diğer" menu (folder-admin items need "manage").
  const moreItems = docsMoreItems({
    spec: !!modules.spec,
    report: reportModuleEnabled(modules, "documents"),
    searching: !!search,
    canManage,
    filtersOn: showFilters,
    inFolder: searchInFolder,
    selecting,
    desktop: !phone,
    autodesk: true,
  });
  // An empty folder says what to do next (#207 §2).
  const emptyActions: EmptyAction[] = [
    ...(canUpload ? [{ label: t("page.emptyActions.upload"), onClick: () => fileInput.current?.click(), primary: true, testId: "empty-upload" }] : []),
    ...(canManage ? [{ label: t("page.emptyActions.newFolder"), onClick: () => setDialog("newFolder") }] : []),
  ];
  function onMore(key: DocsMoreKey) {
    if (key === "autodesk") {
      const next = new URLSearchParams(searchParams);
      next.set("source", "autodesk");
      setSearchParams(next);
    } else if (key === "select") {
      if (selecting) setChecked(new Set());
      setSelecting(!selecting);
    } else if (key === "filter") {
      setShowFilters((v) => !v);
      setFilters(searchText.trim() ? { __name: searchText } : {});
    } else if (key === "inFolder") {
      const next = { ...draft, folderId: searchInFolder ? undefined : folderId, folderIds: undefined };
      setDraft(next);
      if (search) runSearch({ ...search, folderId: next.folderId, folderIds: undefined });
    } else if (key === "report") navigate(reportBuilderUrl(project.id, "documents"));
    else if (key === "spec") navigate(`/projects/${project.id}/spec`);
    else setDialog(key);
  }

  // "+ Yeni → Doküman Yükle": open the picker once the folder is known (still inside the click's user activation).
  useEffect(() => {
    if (!askedUpload.current || folder?.id !== folderId || !settings) return;
    askedUpload.current = false;
    if (canUpload) fileInput.current?.click();
    if (searchParams.has("yukle")) setSearchParams({}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folder, folderId, settings, canUpload]);
  // Reviews take files only (folders are for zip downloads).
  const checkedFiles = (search ? searchResult?.results ?? [] : contents?.files ?? []).filter((f) => checked.has(`file:${f.id}`));

  /**
   * "Öznitelikleri Düzenle (n)": in a folder, its attributes; in search results (files from several
   * folders, #207) each file's own folder's attributes, loaded once per folder.
   */
  async function openBulkAttributes() {
    const fileIds = checkedFiles.map((f) => f.id);
    if (!search) return setBulkDialog({ kind: "attributes", fileIds });
    try {
      const folderIds = [...new Set(checkedFiles.map((f) => f.folderId))];
      const lists = await Promise.all(folderIds.map((id) => documentsApi.folderAttributes(project.id, id)));
      const byFolder = new Map(folderIds.map((id, i) => [id, lists[i]!]));
      setBulkDialog({ kind: "attributes", fileIds, defsByFile: Object.fromEntries(checkedFiles.map((f) => [f.id, byFolder.get(f.folderId) ?? []])) });
    } catch (e) {
      setSearchError((e as Error).message);
    }
  }
  // ISO 19650: "Send to Shared" / "Publish" for the files of a WIP / Shared folder (the transition table).
  const cdeFlow = useCdeFlow(project.id, project.rootFolderId);
  const cdeStep = nextReviewStep(cdeFlow.settings, cdeFlow.roots, stateOfPath(folder?.path));

  function hasDraggedFiles(e: DragEvent): boolean {
    return Array.from(e.dataTransfer.types).includes("Files");
  }

  function onDragEnter(e: DragEvent) {
    if (!canUpload || !hasDraggedFiles(e)) return;
    e.preventDefault();
    dragDepth.current += 1;
    setDragging(true);
  }

  function onDragOver(e: DragEvent) {
    if (!canUpload || !hasDraggedFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  }

  function onDragLeave(e: DragEvent) {
    if (!hasDraggedFiles(e)) return;
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  }

  function onDrop(e: DragEvent) {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    if (!canUpload) return;
    // Folders are read now (the data transfer is empty once this handler returns), then walked.
    const { entries, plain, hasDirectory } = entriesOfDrop(e.dataTransfer);
    if (!hasDirectory) {
      if (plain.length) setPending(plain);
      return;
    }
    void collectFromEntries(entries).then(
      (c) => {
        if (c.truncated) setZipError(t("page.upload.truncated", { max: MAX_FOLDER_FILES }));
        if (c.files.length) setPending(c.files);
        else setZipError(t("page.upload.emptyFolder"));
      },
      (err: Error) => setZipError(err.message),
    );
  }

  function startTreeResize(e: ReactPointerEvent<HTMLDivElement>) {
    if (treeCollapsed || e.button !== 0) return;
    e.preventDefault();
    // Keep the drag on the handle and never start a text selection (the pointer leaves the 10px edge at once).
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Window listeners below still follow the pointer.
    }
    window.getSelection()?.removeAllRanges();
    const startX = e.clientX;
    const startWidth = treeWidth;
    const previousUserSelect = document.body.style.userSelect;
    document.body.style.userSelect = "none";
    const move = (event: PointerEvent) =>
      setTreeWidth(Math.min(MAX_TREE_WIDTH, Math.max(MIN_TREE_WIDTH, startWidth + event.clientX - startX)));
    const stop = () => {
      document.body.style.userSelect = previousUserSelect;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  }

  function rowMenuItems(f: FileDto): ContextMenuItem[] {
    const kind = viewerFor(f.name).kind;
    const items: ContextMenuItem[] = [{ key: "details", label: t("page.rowMenu.details") }];
    if (kind !== "ifc" && kind !== "none") items.push({ key: "open", label: t("common:actions.open") });
    if (f.latest.derivativeStatus === "ready") items.push({ key: "model", label: t("derivative.actions.openModel") });
    if (can(level, "download")) items.push({ key: "download", label: t("common:actions.download") });
    if (can(level, "download")) items.push({ key: "share", label: t("page.rowMenu.share") });
    items.push({ key: "versions", label: t("page.rowMenu.versions") });
    items.push({ key: "copyLink", label: t("page.rowMenu.copyLink") });
    if (canEdit) {
      items.push({ key: "move", label: t("page.rowMenu.move"), separator: true });
      items.push({ key: "copy", label: t("page.rowMenu.copy") });
      if (defs.length) items.push({ key: "attributes", label: t("page.rowMenu.attributes") });
      items.push({ key: "rename", label: t("page.rowMenu.rename") });
      items.push({ key: "delete", label: t("common:actions.delete"), danger: true });
    }
    return items;
  }

  async function onRowMenu(key: string, f: FileDto) {
    if (key === "details") setSelected(f.id);
    else if (key === "open") navigate(viewerPath(project.id, f.name, f.latest.id));
    else if (key === "model") navigate(`/projects/${project.id}/viewer?v=${f.latest.id}`);
    else if (key === "download") window.location.href = documentsApi.downloadUrl(project.id, f.latest.id);
    else if (key === "share") setShare({ files: [shareFile(f)], mode: "external" });
    else if (key === "versions") {
      setSelected(null);
      setVersionHistoryFile(f.id);
    } else if (key === "copyLink") {
      void copyLink(f);
    } else if (key === "move" || key === "copy" || key === "attributes") {
      setBulkDialog({ kind: key, fileIds: [f.id] });
    } else if (key === "rename") {
      const name = await prompt({ title: t("drawer.rename"), defaultValue: f.name, confirmLabel: t("common:actions.save") });
      if (!name || name === f.name) return;
      try {
        await documentsApi.updateFile(project.id, f.id, { name });
        reload();
      } catch (e) {
        setZipError((e as Error).message);
      }
    } else if (key === "delete") {
      const ok = await confirm({
        title: t("drawer.deleteTitle"),
        message: t("drawer.deleteConfirm", { name: f.name }),
        confirmLabel: t("common:actions.delete"),
        danger: true,
      });
      if (!ok) return;
      try {
        await documentsApi.deleteFile(project.id, f.id);
        if (selected === f.id) setSelected(null);
        reload();
        reloadApprovals();
        // Deleted files go to "Silinenler": the note can bring it straight back (#207 §5).
        showToast({
          message: t("undo.fileDeleted", { name: f.name }),
          undo: async () => {
            await documentsApi.restoreFile(project.id, f.id);
            reload();
            reloadApprovals();
          },
        });
      } catch (e) {
        setZipError((e as Error).message);
      }
    }
  }

  const shareFile = (f: FileDto): ShareFile => ({
    id: f.id,
    name: f.name,
    folderId: f.folderId,
    versionId: f.latest.id,
    securityClass: f.securityClass,
    securityClassName: f.securityClassName,
  });
  /** Link for project members: opens the folder with the file's details (they need access to it as usual). */
  async function copyLink(f: FileDto) {
    const url = `${window.location.origin}/projects/${project.id}/files/${f.folderId}?file=${f.id}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(f.id);
      setTimeout(() => setCopied((c) => (c === f.id ? null : c)), 2500);
    } catch {
      window.prompt(t("page.rowMenu.copyLink"), url); // i18n-ok: browser fallback when the clipboard is blocked
    }
  }

  function closeDrawer() {
    setSelected(null);
    if (searchParams.has("file")) setSearchParams({}, { replace: true });
  }

  function toggle(key: string) {
    setChecked((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });
  }

  async function downloadZip() {
    setZipError(null);
    const keys = [...checked];
    const fileIds = keys.filter((k) => k.startsWith("file:")).map((k) => k.slice(5));
    const folderIds = keys.filter((k) => k.startsWith("folder:")).map((k) => k.slice(7));
    try {
      await documentsApi.downloadZip(project.id, { fileIds, folderIds }, search ? t("page.zipSearchName", { code: project.code }) : folder?.name);
    } catch (e) {
      setZipError((e as Error).message);
    }
  }

  async function deleteChecked() {
    setBulkDeleteBusy(true);
    setBulkDeleteError(null);
    const failed: { id: string; message: string }[] = [];
    for (const f of checkedFiles) {
      try {
        await documentsApi.deleteFile(project.id, f.id);
      } catch (e) {
        failed.push({ id: f.id, message: `${f.name}: ${(e as Error).message}` });
      }
    }
    setBulkDeleteBusy(false);
    const deleted = checkedFiles.filter((f) => !failed.some((x) => x.id === f.id));
    if (deleted.length)
      showToast({
        message: t("undo.filesDeleted", { count: deleted.length }),
        undo: async () => {
          for (const f of deleted) await documentsApi.restoreFile(project.id, f.id);
          reload();
          reloadApprovals();
          if (search) setSearch({ ...search });
        },
      });
    setChecked(new Set(failed.map((f) => `file:${f.id}`)));
    if (selected && checkedFiles.some((f) => f.id === selected && !failed.some((x) => x.id === f.id))) setSelected(null);
    reload();
    reloadApprovals();
    if (search) setSearch({ ...search });
    if (failed.length)
      setBulkDeleteError(
        t("page.bulkDelete.partial", {
          deleted: checkedFiles.length - failed.length,
          failed: failed.length,
          errors: failed.map((f) => f.message).join("\n"),
        }),
      );
    else setBulkDeleteOpen(false);
  }

  function closeSearch() {
    setSearch(null);
    setSearchText("");
    setActiveSaved(null);
    setChecked(new Set());
  }

  async function openTransmittal() {
    try {
      const [types, companies] = await Promise.all([worksApi.types(project.id), api.projectCompanies(project.id)]);
      setTransmittal({ types: types.filter((x) => x.category === "transmittal"), companies });
    } catch (e) {
      setZipError((e as Error).message);
    }
  }

  function openHit(hit: FileDto) {
    if (search?.trash) {
      navigate(`/projects/${project.id}/deleted`);
      return;
    }
    closeSearch();
    if (hit.folderId === folderId) setSelected(hit.id);
    else navigate(`/projects/${project.id}/files/${hit.folderId}?file=${hit.id}`);
  }

  // The button's badge counts the filters of the panel while it is open, otherwise those of the search shown.
  const badgeCount = panelOpen ? searchFilterCount(draft) : search ? searchFilterCount(search) : 0;
  const columns = columnKeys.length;

  if (searchParams.get("source") === "autodesk") {
    return (
      <AutodeskDocuments
        projectId={project.id}
        onShowCde={() => {
          const next = new URLSearchParams(searchParams);
          next.delete("source");
          setSearchParams(next);
        }}
      />
    );
  }

  /** A file from the quick access list: its folder, with the file panel open (also when already there). */
  const openQuick = (f: QuickFileDto) => {
    navigate(`/projects/${project.id}/files/${f.folderId}?file=${f.id}`);
    setSelected(f.id);
  };

  return (
    <div
      className={`docs resizable-docs${treeCollapsed ? " tree-collapsed" : ""}${panelOpen && !phone ? " search-panel-open" : ""}`}
      style={{ "--docs-tree-width": treeCollapsed ? "0px" : `${treeWidth}px` } as CSSProperties}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <aside className="docs-tree" data-tour="files-tree">
        {!phone && <QuickAccess projectId={project.id} onOpen={openQuick} />}
        <FolderTree
          projectId={project.id}
          rootId={project.rootFolderId}
          activeId={folderId}
          version={treeVersion}
          onSelect={(id) => navigate(`/projects/${project.id}/files/${id}`)}
        />
        <SavedSearchTree saved={savedSearches} activeId={activeSaved} onRun={runSaved} />
      </aside>
      <div
        className="docs-tree-resizer"
        role="separator"
        aria-label={t("page.treeWidth")}
        aria-orientation="vertical"
        aria-valuemin={MIN_TREE_WIDTH}
        aria-valuemax={MAX_TREE_WIDTH}
        aria-valuenow={treeCollapsed ? 0 : treeWidth}
        onPointerDown={startTreeResize}
        onMouseDown={(e) => e.preventDefault()}
        tabIndex={0}
        onKeyDown={(e) => {
          if (treeCollapsed || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
          e.preventDefault();
          const delta = e.key === "ArrowRight" ? 20 : -20;
          setTreeWidth((w) => Math.min(MAX_TREE_WIDTH, Math.max(MIN_TREE_WIDTH, w + delta)));
        }}
      >
        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => setTreeCollapsed((value) => !value)}
          title={treeCollapsed ? t("page.showTree") : t("page.hideTree")}
          aria-label={treeCollapsed ? t("page.showTree") : t("page.hideTree")}
        >
          {treeCollapsed ? "›" : "‹"}
        </button>
      </div>
      <section className="docs-main">
        {phone && (
          <div className="quick-access-phone">
            <QuickAccess projectId={project.id} onOpen={openQuick} />
          </div>
        )}
        <div className="docs-toolbar" data-tour="files-toolbar">
          <div className="crumbs">
            {folder?.path.map((f, i) => (
              <span key={f.id} className="row" style={{ gap: 4 }}>
                {i > 0 && <span className="sep">/</span>}
                {f.id === folderId ? <strong>{f.name}</strong> : <Link to={`/projects/${project.id}/files/${f.id}`}>{f.name}</Link>}
              </span>
            ))}
          </div>
          {!search?.trash && <SiteReview key={project.id + folderId} pid={project.id} checked={checked}
            files={search ? searchResult?.results ?? [] : contents?.files ?? []} />}
          {folder?.state && <span className="badge info">{folder.stateLabel ?? label("folderState", folder.state)}</span>}
          {gated && (
            <span
              className="badge warn"
              title={settings?.gatedBy ? t("page.gatedHintBy", { setting: settings.gatedBy }) : t("page.gatedHint")}
            >
              {t("page.badges.gated")}
            </span>
          )}
          <span className="badge" title={t("page.yourLevel")}>
            {label("level", level)}
          </span>
          <div className="spacer" />
          {checkedFiles.length > 0 && modules.reviews && cdeStep && !search && (
            <button className="primary" data-testid="cde-send" onClick={() => setDialog("transition")}>
              {t(`cde:${stepLabelKey(cdeStep)}`)} ({checkedFiles.length})
            </button>
          )}
          {checkedFiles.length > 0 && modules.reviews && !search?.trash && (
            <button className={cdeStep && !search ? undefined : "primary"} onClick={() => setDialog("review")}>
              {t("page.actions.startReview", { count: checkedFiles.length })}
            </button>
          )}
          {checkedFiles.length > 0 && !search?.trash && can(level, "download") && (
            <button data-testid="bulk-share" onClick={() => setShare({ files: checkedFiles.map(shareFile), mode: "external" })}>
              <Icon name="link" size={16} />
              {t("share.bulk", { count: checkedFiles.length })}
            </button>
          )}
          {checkedFiles.length > 0 && !search?.trash && canBulkEdit && (
            <>
              <button data-testid="bulk-move" onClick={() => setBulkDialog({ kind: "move", fileIds: checkedFiles.map((f) => f.id) })}>
                {t("bulk.move", { count: checkedFiles.length })}
              </button>
              <button data-testid="bulk-copy" onClick={() => setBulkDialog({ kind: "copy", fileIds: checkedFiles.map((f) => f.id) })}>
                {t("bulk.copy", { count: checkedFiles.length })}
              </button>
              {!search?.trash && (
                <button data-testid="bulk-attributes" onClick={() => void openBulkAttributes()}>
                  {t("bulk.attributes", { count: checkedFiles.length })}
                </button>
              )}
            </>
          )}
          {checkedFiles.length > 0 && !search?.trash && modules.transmittals && (
            <button onClick={() => void openTransmittal()} data-testid="search-transmittal">
              {t("page.actions.createTransmittal", { count: checkedFiles.length })}
            </button>
          )}
          {checked.size > 0 && !search?.trash && (
            <button onClick={() => void downloadZip()} title={t("page.zipHint")}>
              <Icon name="download" size={16} />
              ZIP ({checked.size})
            </button>
          )}
          {checkedFiles.length > 0 && (search || canEdit) && !search?.trash && (
            <button
              className="danger"
              title={t("page.deleteHint")}
              onClick={() => {
                setBulkDeleteError(null);
                setBulkDeleteOpen(true);
              }}
            >
              <Icon name="trash" size={16} />
              {t("page.actions.deleteCount", { count: checkedFiles.length })}
            </button>
          )}
          <form
            className="docs-search"
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              const q = searchText.trim();
              if (q || searchFilterCount(draft)) runSearch({ ...draft, q: q || undefined });
              else closeSearch();
            }}
          >
            <Icon name="search" size={15} />
            <input
              type="search"
              placeholder={searchInFolder ? t("page.search.placeholderInFolder") : t("page.search.placeholder")}
              aria-label={t("page.search.label")}
              title={t("page.search.hint")}
              value={searchText}
              onChange={(e) => {
                const value = e.target.value;
                setSearchText(value);
                setFilters((f) => {
                  const next = { ...f };
                  if (value.trim()) next.__name = value;
                  else delete next.__name;
                  return next;
                });
                if (!value) setSearch(null);
              }}
            />
            {searchText.trim() && (search?.q ?? "") !== searchText.trim() && (
              <button type="submit" className="docs-search-go" title={t("page.search.goHint")}>
                {searchInFolder ? t("page.search.goInFolder") : t("page.search.goInProject")} ↵
              </button>
            )}
          </form>
          <button
            type="button"
            className={panelOpen ? "active" : undefined}
            aria-pressed={panelOpen}
            data-testid="search-panel-toggle"
            aria-label={t("searchPanel.button")}
            title={t("searchPanel.openHint")}
            onClick={() => (panelOpen ? setPanelOpen(false) : openPanel())}
          >
            <Icon name="filter" size={16} />
            {phone ? null : t("searchPanel.button")}
            {badgeCount > 0 && <span className="badge info">{badgeCount}</span>}
          </button>
          {!phone && <ColumnChooser columns={chooserColumns} shown={colShown} onToggle={(key) => toggleColumn(key)} onReset={resetColumns} resetLabel={t("columnsChooser.reset")} />}
          {canUpload && (
            <>
              <div className="upload-menu">
                <button
                  className="primary"
                  data-shortcut="new"
                  data-tour="files-upload"
                  data-testid="upload-button"
                  aria-haspopup="menu"
                  aria-expanded={uploadMenu}
                  onClick={() => (canPickFolder ? setUploadMenu((o) => !o) : fileInput.current?.click())}
                >
                  <Icon name="upload" size={16} />
                  {t("common:actions.upload")}
                  {canPickFolder && <Icon name="chevronDown" />}
                </button>
                {uploadMenu && (
                  <ul className="upload-menu-list card" role="menu" onMouseLeave={() => undefined}>
                    <li role="none">
                      <button role="menuitem" data-testid="upload-files" onClick={() => { setUploadMenu(false); fileInput.current?.click(); }}>
                        <Icon name="file" size={16} /> {t("page.upload.files")}
                      </button>
                    </li>
                    <li role="none">
                      <button role="menuitem" data-testid="upload-folder" onClick={() => { setUploadMenu(false); folderInput.current?.click(); }}>
                        <Icon name="folder" size={16} /> {t("page.upload.folder")}
                      </button>
                    </li>
                  </ul>
                )}
              </div>
              <input
                ref={fileInput}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  if (e.target.files?.length) setPending([...e.target.files]);
                  e.target.value = "";
                }}
              />
            </>
          )}
          <MoreMenu items={moreItems} onSelect={onMore} />
        </div>
        <div
          className={`docs-list${dragging ? " dragging" : ""}`}
          data-tour="files-list"
        >
          {(error || folderError) && <p className="error" style={{ margin: 16 }}>{error || folderError}</p>}
          {zipError && <p className="error" style={{ margin: 16 }}>{zipError}</p>}
          {hint && (
            <div className="notice small row wrap" style={{ margin: 12 }}>
              <span style={{ flex: 1 }}>
                {hint === "yukle"
                  ? canUpload
                    ? t("page.hints.upload")
                    : t("page.hints.uploadNotAllowed")
                  : t("page.hints.review")}
              </span>
              {hint === "yukle" && canUpload && (
                <button className="small primary" onClick={() => fileInput.current?.click()}>
                  {t("page.actions.chooseFiles")}
                </button>
              )}
              <button className="ghost small" onClick={() => setHint(null)} aria-label={t("common:actions.close")}>
                <Icon name="close" />
              </button>
            </div>
          )}
          {search ? (
            <DocsSearchResults
              projectId={project.id}
              result={searchResult}
              error={searchError}
              query={search.q ?? ""}
              scope={(search.trash ? "trash" : scopeOf(search)) as ResultScope}
              sort={search.sort ?? (search.q?.trim() ? "relevance" : "name")}
              dir={search.dir ?? ((search.sort ?? (search.q?.trim() ? "relevance" : "name")) === "name" ? "asc" : "desc")}
              onSort={(sort, dir) => setSearch({ ...search, sort, dir, offset: undefined })}
              onPage={(offset) => {
                setChecked(new Set());
                setSearch({ ...search, offset: offset || undefined });
              }}
              checked={checked}
              onToggle={toggle}
              onToggleAll={(on) =>
                setChecked((c) => {
                  const n = new Set(c);
                  for (const h of searchResult?.results ?? []) {
                    if (on) n.add(`file:${h.id}`);
                    else n.delete(`file:${h.id}`);
                  }
                  return n;
                })
              }
              onOpen={openHit}
              onOpenVersion={setVersionHistoryFile}
              onClose={closeSearch}
              onEdit={() => openPanel()}
              filterCount={searchFilterCount(search)}
              phone={phone}
              selecting={selecting}
              filters={<FilterChips params={search} names={chipNames} onChange={(next) => runSearch(next)} />}
            />
          ) : phone ? (
            <div className="docs-cards-wrap">
              {showFilters && <PhoneFilters defs={defs} filters={filters} onChange={setFilters} />}
              <DocsCards
                folders={contents?.folders}
                virtualFolders={contents?.virtualFolders}
                files={sortedFiles}
                selectedId={selected}
                selecting={selecting}
                checked={checked}
                iconFor={iconFor}
                badges={(f) => (
                  <>
                    <ApprovalBadge projectId={project.id} approval={approvalByVersion.get(f.latest.id)} />
                    <CdeStatusBadge status={f.cdeStatus} />
                    <DerivativeBadge file={f} projectId={project.id} />
                  </>
                )}
                emptyText={contents ? (canUpload ? t("page.emptyPhoneCanUpload") : t("page.empty")) : null}
                emptyActions={emptyActions}
                onOpenFolder={(id) => navigate(`/projects/${project.id}/files/${id}`)}
                onOpenFile={setSelected}
                onOpenVersion={(id) => {
                  setSelected(null);
                  setVersionHistoryFile(id);
                }}
                onToggle={toggle}
                onVirtual={
                  folder?.canUpload
                    ? (name) => {
                        setVirtualTarget(name);
                        virtualInput.current?.click();
                      }
                    : null
                }
              />
              {contents && contents.files.length > 0 && visibleFiles.length === 0 && (
                <p className="muted record-cards-empty">{t("page.noFilterMatch")}</p>
              )}
            </div>
          ) : (
            <table className="docs-grid" style={{ width: columnKeys.reduce((sum, k) => sum + colWidth(k), 0) }}>
              <colgroup>
                {columnKeys.map((k) => (
                  <col key={k} style={{ width: colWidth(k) }} />
                ))}
              </colgroup>
              <thead>
                <tr>
                  <th className="sticky-col sticky-check">
                    <input
                      type="checkbox"
                      style={{ width: "auto" }}
                      aria-label={t("common:actions.selectAll")}
                      checked={!!contents && checked.size > 0 && checked.size === contents.folders.length + visibleFiles.length}
                      onChange={(e) =>
                        setChecked(
                          e.target.checked
                            ? new Set([
                                ...(contents?.folders ?? []).map((f) => `folder:${f.id}`),
                                ...visibleFiles.map((f) => `file:${f.id}`),
                              ])
                            : new Set(),
                        )
                      }
                    />
                  </th>
                  {(
                    [
                      ["name", t("common:fields.name"), "name", "sticky-col sticky-name"],
                      ["description", t("common:fields.description"), "description"],
                      ["version", t("columns.version"), "version"],
                    ] as const
                  )
                    .filter(([key]) => colShown(key))
                    .map(([key, text, sortKey, className]) => (
                    <ColumnHeader
                      key={key}
                      label={text}
                      sortKey={sortKey}
                      className={className}
                      {...headerProps(key)}
                    />
                  ))}
                  {defs.filter((d) => colShown(`attr:${d.id}`)).map((d) => (
                    <ColumnHeader
                      key={d.id}
                      label={`${d.name}${d.required ? " *" : ""}`}
                      title={d.inherited ? t("page.attributeInherited") : t("page.attributeOwn")}
                      sortKey={`attr:${d.name}`}
                      {...headerProps(`attr:${d.id}`)}
                    />
                  ))}
                  {colShown("size") && <ColumnHeader label={t("common:fields.size")} sortKey="size" {...headerProps("size")} />}
                  {colShown("user") && <ColumnHeader label={t("page.columns.lastUploader")} sortKey="user" {...headerProps("user")} />}
                  {colShown("date") && <ColumnHeader label={t("common:fields.date")} sortKey="date" dataTour="docs-date" {...headerProps("date")} />}
                  {colShown("approval") && <ColumnHeader label={t("page.columns.approval")} dataTour="docs-approval" {...headerProps("approval")} />}
                  {colShown("status") && <ColumnHeader label={t("common:fields.status")} {...headerProps("status")} />}
                </tr>
                {showFilters && <FilterRow defs={defs} filters={filters} onChange={setFilters} shown={colShown} />}
              </thead>
              <tbody>
                {sortedFolders.map((f) => (
                  <FolderRow
                    key={f.id}
                    folder={f}
                    shown={colShown}
                    defs={defs}
                    checked={checked.has(`folder:${f.id}`)}
                    onToggle={() => toggle(`folder:${f.id}`)}
                    onOpen={() => navigate(`/projects/${project.id}/files/${f.id}`)}
                    canEdit={can(f.myLevel ?? "none", "edit")}
                    onSaveDescription={async (description) => {
                      await documentsApi.updateFolder(project.id, f.id, { description });
                      reload();
                    }}
                  />
                ))}
                {contents?.virtualFolders?.map((v) => (
                  <tr
                    key={`virtual:${v.name}`}
                    className={`virtual-row${folder?.canUpload ? " clickable" : ""}`}
                    title={
                      folder?.canUpload
                        ? t("page.virtual.hintCanUpload")
                        : t("page.virtual.hint")
                    }
                    onClick={() => {
                      if (!folder?.canUpload) return;
                      setVirtualTarget(v.name);
                      virtualInput.current?.click();
                    }}
                    onDragOver={(e) => folder?.canUpload && e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setDragging(false);
                      const dropped = [...e.dataTransfer.files];
                      if (folder?.canUpload && dropped.length) void materialize(v.name, dropped);
                    }}
                  >
                    <td className="sticky-col sticky-check" />
                    <td className="sticky-col sticky-name">
                      <span className="name-cell">
                        <span className="name-icon">
                          <Icon name="folder" size={18} />
                        </span>
                        <span className="name-text" style={{ fontStyle: "italic" }}>
                          {v.name}
                        </span>
                        {folder?.canUpload && (
                          <button
                            className="small ghost"
                            title={v.descendantCount ? t("page.virtual.createdOnFirstFileWithSub", { count: v.descendantCount }) : t("page.virtual.createdOnFirstFile")}
                            onClick={(e) => {
                              e.stopPropagation();
                              void materialize(v.name);
                            }}
                          >
                            {t("page.virtual.actions.createNow")}
                          </button>
                        )}
                      </span>
                    </td>
                    {colShown("description") && (
                      <td className="muted small">
                        {v.descendantCount ? t("page.virtual.noteWithSub", { count: v.descendantCount }) : t("page.virtual.note")}
                      </td>
                    )}
                    {columnKeys.filter((k) => k !== "check" && k !== "name" && k !== "description" && k !== "status").length > 0 && (
                      <td colSpan={columnKeys.filter((k) => k !== "check" && k !== "name" && k !== "description" && k !== "status").length} />
                    )}
                    {colShown("status") && <td>{v.state && <span className="badge">{v.stateLabel ?? label("folderState", v.state)}</span>}</td>}
                  </tr>
                ))}
                {sortedFiles.map((f) => (
                  <tr
                    key={f.id}
                    className={`clickable${selected === f.id ? " selected" : ""}`}
                    onClick={() => setSelected(f.id)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setRowMenu({ file: f, x: e.clientX, y: e.clientY });
                    }}
                  >
                    <td className="sticky-col sticky-check" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        style={{ width: "auto" }}
                        aria-label={t("selectItem", { name: f.name })}
                        checked={checked.has(`file:${f.id}`)}
                        onChange={() => toggle(`file:${f.id}`)}
                      />
                    </td>
                    <td className="sticky-col sticky-name">
                      <span className="name-cell">
                        <span className="name-icon">{iconFor(f.extension)}</span>
                        <span className="name-text" title={f.name}>
                          {f.name}
                        </span>
                        <button
                          className="ghost small name-more"
                          title={t("page.fileActions")}
                          aria-label={t("page.fileActionsFor", { name: f.name })}
                          aria-haspopup="menu"
                          onClick={(e) => {
                            e.stopPropagation();
                            const r = e.currentTarget.getBoundingClientRect();
                            setRowMenu({ file: f, x: r.left, y: r.bottom + 4 });
                          }}
                        >
                          ⋮
                        </button>
                      </span>
                    </td>
                    {colShown("description") && <td onClick={(e) => e.stopPropagation()}>
                      <DescriptionCell
                        value={f.description}
                        canEdit={canEdit}
                        onSave={async (description) => {
                          await documentsApi.updateFile(project.id, f.id, { description });
                          reload();
                        }}
                      />
                    </td>}
                    {colShown("version") && <td onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        className="version-link"
                        title={t("page.openVersionHistory", { name: f.name })}
                        onClick={() => {
                          setSelected(null);
                          setVersionHistoryFile(f.id);
                        }}
                      >
                        V{f.currentVersion}
                      </button>
                      <CodeChips suitability={f.latest.suitabilityCode} revision={f.latest.revisionCode} />
                    </td>}
                    {defs.filter((d) => colShown(`attr:${d.id}`)).map((d) => (
                      <td key={d.id} className="small">
                        {f.attributes[d.name] ?? ""}
                      </td>
                    ))}
                    {colShown("size") && <td className="muted">{formatSize(f.latest.size)}</td>}
                    {colShown("user") && <td className="muted">{f.latest.uploadedByName}</td>}
                    {colShown("date") && <td className="muted">{formatDate(f.latest.uploadedAt)}</td>}
                    {colShown("approval") && <td>
                      <ApprovalBadge projectId={project.id} approval={approvalByVersion.get(f.latest.id)} />
                    </td>}
                    {colShown("status") && <td>
                      {/* Status in this column for files and folders alike; "Aç" is in the row menu. */}
                      <CdeStatusBadge status={f.cdeStatus} />
                      {f.cdeStatus ? " " : null}
                      {!f.cdeStatus && !showsDerivative(f) && folder?.state && (
                        <span className="badge info">{folder.stateLabel ?? label("folderState", folder.state)}</span>
                      )}
                      <DerivativeBadge file={f} projectId={project.id} showOpen={false} />
                      {/* ISO 19650-5 security class (#279): shown when above the project's base class. */}
                      <SecurityClassBadge item={f} classes={securityClasses} />
                    </td>}
                  </tr>
                ))}
                {contents && !contents.folders.length && !contents.files.length && !contents.virtualFolders?.length && (
                  <tr>
                    <td colSpan={columns} className="muted" style={{ padding: 0 }}>
                      <EmptyState text={canUpload ? t("page.emptyCanUpload") : t("page.empty")} actions={emptyActions} />
                    </td>
                  </tr>
                )}
                {contents && contents.files.length > 0 && visibleFiles.length === 0 && (
                  <tr>
                    <td colSpan={columns} className="muted" style={{ padding: 24, textAlign: "center" }}>
                      {t("page.noFilterMatch")}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </div>
      </section>

      <input
        ref={(el) => {
          folderInput.current = el;
          // webkitdirectory is not in React's input attributes; every current browser has it.
          el?.setAttribute("webkitdirectory", "");
        }}
        type="file"
        multiple
        hidden
        data-testid="upload-folder-input"
        onChange={(e) => {
          const c = collectFromInput(e.target.files ?? []);
          e.target.value = "";
          if (c.truncated) setZipError(t("page.upload.truncated", { max: MAX_FOLDER_FILES }));
          if (c.files.length) setPending(c.files);
          else setZipError(t("page.upload.emptyFolder"));
        }}
      />
      <input
        ref={virtualInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const picked = [...(e.target.files ?? [])];
          e.target.value = "";
          if (virtualTarget && picked.length) void materialize(virtualTarget, picked);
          setVirtualTarget(null);
        }}
      />
      {share && <ShareDialog projectId={project.id} files={share.files} initialMode={share.mode} onClose={() => setShare(null)} />}
      {bulkDialog && bulkDialog.kind !== "attributes" && (
        <BulkTransferDialog
          projectId={project.id}
          mode={bulkDialog.kind}
          files={[...(contents?.files ?? []), ...(searchResult?.results ?? [])]
            .filter((f, i, all) => bulkDialog.fileIds.includes(f.id) && all.findIndex((x) => x.id === f.id) === i)
            .map((f) => ({ id: f.id, name: f.name, folderId: f.folderId }))}
          onClose={() => setBulkDialog(null)}
          onDone={() => {
            setChecked(new Set());
            refreshAll();
            if (search) setSearch({ ...search });
          }}
        />
      )}
      {bulkDialog?.kind === "attributes" && (
        <BulkAttributesDialog
          projectId={project.id}
          files={(bulkDialog.defsByFile ? (searchResult?.results ?? []) : (contents?.files ?? [])).filter((f) => bulkDialog.fileIds.includes(f.id))}
          defs={defs}
          defsByFile={bulkDialog.defsByFile}
          onClose={() => setBulkDialog(null)}
          onDone={() => {
            reload();
            if (search) setSearch({ ...search });
          }}
        />
      )}
      {copied && (
        <div className="toast-note small" role="status">
          {t("page.linkCopied")}
        </div>
      )}
      {bulkDeleteOpen && (
        <Dialog title={t("page.bulkDelete.dialogTitle")} onClose={() => !bulkDeleteBusy && setBulkDeleteOpen(false)}>
          <p style={{ marginTop: 0 }}>
            <Trans t={t} i18nKey="page.bulkDelete.body" count={checkedFiles.length} components={{ b: <strong /> }} />
          </p>
          <ul className="bulk-delete-list">
            {checkedFiles.slice(0, 8).map((f) => (
              <li key={f.id}>{f.name}</li>
            ))}
            {checkedFiles.length > 8 && <li className="muted">{t("page.bulkDelete.more", { count: checkedFiles.length - 8 })}</li>}
          </ul>
          {checked.size > checkedFiles.length && <p className="muted small">{t("page.bulkDelete.foldersKept")}</p>}
          {bulkDeleteError && <p className="error" style={{ whiteSpace: "pre-line" }}>{bulkDeleteError}</p>}
          <div className="dialog-actions">
            <button disabled={bulkDeleteBusy} onClick={() => setBulkDeleteOpen(false)}>
              {t("common:actions.cancel")}
            </button>
            <button className="danger" disabled={bulkDeleteBusy || !checkedFiles.length} onClick={() => void deleteChecked()}>
              {bulkDeleteBusy ? <LoadingSpinner className="small" /> : t("page.bulkDelete.confirmButton", { count: checkedFiles.length })}
            </button>
          </div>
        </Dialog>
      )}
      {virtualError && (
        <Dialog title={t("page.virtual.errorTitle")} onClose={() => setVirtualError(null)}>
          <p className="error">{virtualError}</p>
        </Dialog>
      )}
      {panelOpen && (
        <SearchPanel
          projectId={project.id}
          rootFolderId={project.rootFolderId}
          folderId={folderId}
          folderName={folder?.name ?? ""}
          params={draft}
          onChange={(next) => {
            setDraft(next);
            if (next.q !== draft.q) setSearchText(next.q ?? "");
          }}
          onSearch={(params) => runSearch(params)}
          onClose={() => setPanelOpen(false)}
          recent={recent}
          saved={savedSearches}
          onSavedChanged={reloadSaved}
          onRunSaved={runSaved}
          isProjectAdmin={!!project.isProjectAdmin}
          attributeDefs={panelLists?.[0] ?? []}
          members={panelLists?.[1] ?? []}
          companies={panelLists?.[2] ?? []}
          tab={panelTab}
          onTab={setPanelTab}
        />
      )}
      {transmittal &&
        (transmittal.types.length ? (
          <CreateWorkDialog
            types={transmittal.types}
            companies={transmittal.companies}
            initialType={transmittal.types.length === 1 ? transmittal.types[0] : undefined}
            prefill={{
              links: checkedFiles.map((f) => ({ kind: "file_version" as const, targetId: f.latest.id })),
              linkedFiles: checkedFiles.map((f) => ({ id: f.latest.id, name: f.name, securityClass: f.securityClass, securityClassName: f.securityClassName, securityClassOwn: f.securityClassOwn })),
            }}
            onClose={() => setTransmittal(null)}
            onCreated={(w) => {
              setTransmittal(null);
              navigate(`/projects/${project.id}/works/${w.id}`);
            }}
          />
        ) : (
          <Dialog title={t("page.actions.createTransmittal", { count: checkedFiles.length })} onClose={() => setTransmittal(null)}>
            <p>{t("page.noTransmittalType")}</p>
          </Dialog>
        ))}
      {rowMenu && (
        <ContextMenu
          x={rowMenu.x}
          y={rowMenu.y}
          label={t("page.fileActionsFor", { name: rowMenu.file.name })}
          items={rowMenuItems(rowMenu.file)}
          onSelect={(key) => void onRowMenu(key, rowMenu.file)}
          onClose={closeRowMenu}
        />
      )}
      {selected && (
        <FileDrawer projectId={project.id} fileId={selected} level={level} onClose={closeDrawer} onChanged={reload} />
      )}
      {versionHistoryFile && (
        <VersionHistoryDrawer
          projectId={project.id}
          fileId={versionHistoryFile}
          level={level}
          onClose={() => setVersionHistoryFile(null)}
        />
      )}
      {pending && folder && (
        <UploadDialog
          projectId={project.id}
          folder={folder}
          attributes={defs}
          files={pending}
          existing={contents?.files}
          onClose={() => setPending(null)}
          onDone={() => {
            reload();
            reloadApprovals();
          }}
        />
      )}
      {dialog === "review" && (
        <StartReviewDialog
          projectId={project.id}
          rootFolderId={project.rootFolderId}
          files={checkedFiles}
          onClose={() => setDialog(null)}
          onStarted={() => {
            setChecked(new Set());
            reloadApprovals();
          }}
        />
      )}
      {dialog === "transition" && cdeStep && (
        <StartReviewDialog
          projectId={project.id}
          rootFolderId={project.rootFolderId}
          files={checkedFiles}
          transition={cdeStep}
          onClose={() => setDialog(null)}
          onStarted={() => {
            setChecked(new Set());
            reloadApprovals();
          }}
        />
      )}
      {dialog === "newFolder" && (
        <NewFolderDialog
          projectId={project.id}
          parentId={folderId}
          onClose={() => setDialog(null)}
          onCreated={refreshAll}
        />
      )}
      {dialog === "permissions" && folder && (
        <PermissionsDialog projectId={project.id} folder={folder} onClose={() => setDialog(null)} />
      )}
      {dialog === "settings" && folder && (
        <FolderSettingsDialog
          projectId={project.id}
          folder={folder}
          parent={folder.path[folder.path.length - 2]}
          isProjectAdmin={!!project.isProjectAdmin}
          onClose={() => setDialog(null)}
          onChanged={refreshAll}
          onDeleted={() => navigate(`/projects/${project.id}/files/${folder.parentId ?? ""}`)}
        />
      )}
    </div>
  );
}
