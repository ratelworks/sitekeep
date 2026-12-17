import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { FolderDto, FolderSearchHitDto } from "@sitekeep/shared";
import { documentsApi } from "../api";
import { Icon } from "../../../shared/ui/Icon";
import { LoadingIndicator } from "../../../shared/ui/LoadingIndicator";

interface Props {
  projectId: string;
  rootId: string;
  activeId: string;
  /** Bump to reload expanded nodes. */
  version: number;
  onSelect(id: string): void;
}

/** Height of a tree row in pixels; rows are windowed above WINDOW_FROM rows. */
export const TREE_ROW_HEIGHT = 30;
const WINDOW_FROM = 120;
const OVERSCAN = 12;
const SEARCH_LIMIT = 100;

interface Row {
  folder: FolderDto;
  depth: number;
}

/**
 * Folder tree: lazily loaded, windowed when it is long (only the rows in view are in the page, a project can have
 * thousands of folders), with a search over all folders and "show in tree" for the open folder.
 */
export function FolderTree({ projectId, rootId, activeId, version, onSelect }: Props) {
  const { t } = useTranslation("documents");
  const [children, setChildren] = useState<Record<string, FolderDto[]>>({});
  const [open, setOpen] = useState<Set<string>>(new Set([rootId]));
  const [root, setRoot] = useState<FolderDto | null>(null);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<{ folders: FolderSearchHitDto[]; total: number } | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const [range, setRange] = useState({ top: 0, height: 600 });
  // After "show in tree": scroll to this folder once its row exists.
  const [reveal, setReveal] = useState<string | null>(null);

  async function load(id: string) {
    // A folder that fails to load (deleted meanwhile, or the session ended while it was on its way) stays
    // closed; the page around the tree shows the real error.
    const c = await documentsApi.contents(projectId, id).catch(() => null);
    if (!c) return;
    setChildren((m) => ({ ...m, [id]: c.folders }));
    if (id === rootId) setRoot(c.folder);
  }

  /** Opens every folder on the way to `id` (loading the ones not loaded yet). */
  const expandTo = useCallback(
    async (id: string, loaded: Record<string, FolderDto[]>) => {
      const f = await documentsApi.folder(projectId, id).catch(() => null);
      if (!f) return;
      const ids = f.path.map((p) => p.id);
      setOpen((s) => new Set([...s, ...ids]));
      for (const pid of ids) if (!loaded[pid]) void load(pid);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [projectId, rootId],
  );

  useEffect(() => {
    setChildren({});
    void load(rootId);
    void expandTo(activeId, {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, rootId, version]);

  useEffect(() => {
    void expandTo(activeId, children);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  function toggle(id: string) {
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else {
        n.add(id);
        if (!children[id]) void load(id);
      }
      return n;
    });
  }

  const rows = useMemo(() => {
    if (!root) return [] as Row[];
    const out: Row[] = [];
    const walk = (f: FolderDto, depth: number) => {
      out.push({ folder: f, depth });
      if (!open.has(f.id)) return;
      for (const k of children[f.id] ?? []) walk(k, depth + 1);
    };
    walk(root, 0);
    return out;
  }, [root, open, children]);

  // The tree lives inside the scrolling aside: read its scroll position to know which rows are in view.
  const windowed = rows.length > WINDOW_FROM && !query.trim();
  useEffect(() => {
    const scroller = wrap.current?.closest<HTMLElement>(".docs-tree");
    if (!scroller || !windowed) return;
    const measure = () => {
      const box = wrap.current;
      if (!box) return;
      setRange({ top: scroller.scrollTop - box.offsetTop, height: scroller.clientHeight || 600 });
    };
    measure();
    scroller.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    return () => {
      scroller.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, [windowed]);

  // Search over every folder of the project (one request, the server folds Turkish letters).
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setHits(null);
      setSearchError(null);
      return;
    }
    const ctl = new AbortController();
    const timer = setTimeout(() => {
      documentsApi.folderSearch(projectId, q, { limit: SEARCH_LIMIT }, ctl.signal).then(
        (r) => {
          setHits(r);
          setSearchError(null);
        },
        (e: Error) => {
          if (!ctl.signal.aborted) setSearchError(e.message);
        },
      );
    }, 200);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, [projectId, query]);

  /** "Show in tree": clears the search, opens the path to the folder and scrolls to it. */
  function showInTree(id: string) {
    setQuery("");
    setReveal(id);
    void expandTo(id, children);
  }

  useLayoutEffect(() => {
    if (!reveal) return;
    const index = rows.findIndex((r) => r.folder.id === reveal);
    const scroller = wrap.current?.closest<HTMLElement>(".docs-tree");
    if (index < 0 || !scroller || !wrap.current) return;
    const y = wrap.current.offsetTop + index * TREE_ROW_HEIGHT;
    scroller.scrollTop = Math.max(0, y - scroller.clientHeight / 2);
    setReveal(null);
  }, [reveal, rows]);

  const first = windowed ? Math.max(0, Math.floor(range.top / TREE_ROW_HEIGHT) - OVERSCAN) : 0;
  const last = windowed ? Math.min(rows.length, Math.ceil((range.top + range.height) / TREE_ROW_HEIGHT) + OVERSCAN) : rows.length;

  function renderRow({ folder: f, depth }: Row, index: number) {
    const kids = children[f.id];
    const isOpen = open.has(f.id);
    return (
      <div
        key={f.id}
        className={`tree-node${f.id === activeId ? " active" : ""}`}
        style={windowed ? { position: "absolute", top: index * TREE_ROW_HEIGHT, left: 0, right: 0, height: TREE_ROW_HEIGHT - 2, paddingLeft: 8 + depth * 14 } : { paddingLeft: 8 + depth * 14 }}
        data-tour-folder-id={f.id}
        data-folder-id={f.id}
        onClick={() => onSelect(f.id)}
      >
        <span
          className="tree-toggle"
          onClick={(e) => {
            e.stopPropagation();
            toggle(f.id);
          }}
        >
          {(kids ? kids.length > 0 : !!f.hasChildren) ? (isOpen ? <Icon name="chevronDown" /> : <Icon name="chevronRight" />) : ""}
        </span>
        <span className="row-icon"><Icon name="folder" /></span>
        <span className="tree-name" title={f.name}>
          {f.name}
        </span>
      </div>
    );
  }

  return (
    <div className="folder-tree">
      <div className="tree-search">
        <input
          type="search"
          value={query}
          placeholder={t("tree.searchPlaceholder")}
          aria-label={t("tree.search")}
          data-testid="tree-search"
          onChange={(e) => setQuery(e.target.value)}
        />
        <button
          type="button"
          className="ghost small"
          title={t("tree.showInTree")}
          aria-label={t("tree.showInTree")}
          data-testid="tree-show"
          onClick={() => showInTree(activeId)}
        >
          <Icon name="locate" size={15} />
        </button>
      </div>
      {query.trim() ? (
        <div className="tree-hits" data-testid="tree-hits">
          {searchError && <p className="error small">{searchError}</p>}
          {!hits && !searchError && <LoadingIndicator compact />}
          {hits && !hits.folders.length && <p className="muted small tree-empty">{t("tree.noMatch")}</p>}
          {hits?.folders.map((h) => (
            <div key={h.id} className={`tree-node tree-hit${h.id === activeId ? " active" : ""}`} onClick={() => onSelect(h.id)}>
              <span className="row-icon"><Icon name="folder" /></span>
              <span className="tree-name" title={h.path.join(" / ")}>
                {h.name}
                {h.path.length > 1 && <span className="muted small tree-hit-path"> {h.path.slice(0, -1).join(" / ")}</span>}
              </span>
              <button
                type="button"
                className="ghost small tree-hit-show"
                title={t("tree.showInTree")}
                aria-label={t("tree.showInTreeFor", { name: h.name })}
                onClick={(e) => {
                  e.stopPropagation();
                  showInTree(h.id);
                }}
              >
                <Icon name="locate" size={14} />
              </button>
            </div>
          ))}
          {hits && hits.total > hits.folders.length && (
            <p className="muted small tree-empty">{t("tree.more", { count: hits.total - hits.folders.length })}</p>
          )}
        </div>
      ) : root ? (
        <div ref={wrap} className="tree-rows" style={windowed ? { position: "relative", height: rows.length * TREE_ROW_HEIGHT } : undefined} data-rows={rows.length}>
          {rows.slice(first, last).map((r, i) => renderRow(r, first + i))}
        </div>
      ) : (
        <div ref={wrap}>
          <LoadingIndicator compact />
        </div>
      )}
    </div>
  );
}
