/**
 * PDF viewer with markups (Forma Docs style): page navigation, zoom, fit width, and
 * pen / rectangle / revision cloud / arrow / text / highlighter / polyline / stamp markups stored
 * per file version, plus light measurement (distance, path length, area) on a page scale set by
 * a two-point calibration or a drawing scale (1:100 …).
 * Markups start as drafts (only the author sees them) and are published explicitly.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Icon, type IconName } from "../../../shared/ui/Icon";
import { useTranslation } from "react-i18next";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import type { PDFDocumentProxy, PDFPageProxy, PageViewport } from "pdfjs-dist";
import {
  MARKUP_STAMPS,
  METRES_PER_PDF_POINT,
  metresPerUnitForRatio,
  metresPerUnitFromLine,
  pageScale,
  type IssueLinkDto,
  type MarkupDto,
  type MarkupShape,
  type MarkupStamp,
  type PdfPoint,
} from "@sitekeep/shared";
import { i18n, useLabel } from "../../../i18n";
import { api, formatDate } from "../../../shared/api/api";
import { documentsApi } from "../api";
import { viewersApi } from "../../../shared/api/api-viewers";
import { useAuth } from "../../../app/context/auth";
import { useAsk } from "../../../shared/ui/Ask";
import { useLoad, useProject } from "../../../app/context/project";
import {
  SHAPE_LABEL_KEYS,
  ShapeSvg,
  formatMeasure,
  formatScale,
  shapeBox,
  stampColour,
  stampLabel,
  unionBox,
  type Projection,
  type Px,
} from "../../../pdf/shapes";
import { formatNumber } from "../../../shared/lib/format";
import { openPdf } from "../../../pdf/pdfjs";
import { PdfFind, PdfHitLayer, PdfThumbnails, type PdfHit } from "../../../pdf/PdfNavigator";
import { MarkupIssueDialog as MarkupIssueDialogComponent } from "../components/MarkupIssueDialog";
import { webCapability } from "../../../sdk";
import { ViewerHeader } from "../../../viewers/ViewerHeader";
import "../../../viewers/viewers.css";

/** "area" draws a measure shape with `area: true`. */
type Tool = "select" | MarkupShape["type"] | "area";
/** Tools drawn point by point (click adds a point; double-click, Enter or "Bitir" finishes). */
const MULTI_POINT = new Set<Tool>(["polyline", "measure", "area"]);

const TOOLS: {
  id: Tool;
  icon: IconName;
  labelKey: "documents:viewer.tools.select" | "documents:viewer.tools.area" | (typeof SHAPE_LABEL_KEYS)[MarkupShape["type"]];
}[] = [
  { id: "select", icon: "select", labelKey: "documents:viewer.tools.select" },
  { id: "pen", icon: "pen", labelKey: SHAPE_LABEL_KEYS.pen },
  { id: "rect", icon: "rect", labelKey: SHAPE_LABEL_KEYS.rect },
  { id: "cloud", icon: "cloud", labelKey: SHAPE_LABEL_KEYS.cloud },
  { id: "arrow", icon: "arrow", labelKey: SHAPE_LABEL_KEYS.arrow },
  { id: "text", icon: "text", labelKey: SHAPE_LABEL_KEYS.text },
  { id: "pin", icon: "pin", labelKey: SHAPE_LABEL_KEYS.pin },
  { id: "highlight", icon: "highlight", labelKey: SHAPE_LABEL_KEYS.highlight },
  { id: "polyline", icon: "polyline", labelKey: SHAPE_LABEL_KEYS.polyline },
  { id: "stamp", icon: "stamp", labelKey: SHAPE_LABEL_KEYS.stamp },
];
/** Measurement tools, shown after the markup tools. */
const MEASURE_TOOLS: typeof TOOLS = [
  { id: "measure", icon: "ruler", labelKey: SHAPE_LABEL_KEYS.measure },
  { id: "area", icon: "area", labelKey: "documents:viewer.tools.area" },
  { id: "scale", icon: "scale", labelKey: SHAPE_LABEL_KEYS.scale },
];
/** Drawing scales offered without calibration (the PDF printed at its paper size). */
const SCALE_RATIOS = [1, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000];
/** Highlighter stroke in PDF points. */
const HIGHLIGHT_WIDTH = 12;
const COLORS = ["#d92d20", "#f79009", "#12b76a", "#1f4e79", "#7a5af8", "#101828"];
const WIDTHS = [
  { value: 1, labelKey: "viewer.widths.thin", text: 10 },
  { value: 2, labelKey: "viewer.widths.medium", text: 14 },
  { value: 4, labelKey: "viewer.widths.thick", text: 20 },
] as const;
const STATUS_COLORS: Record<string, string> = { open: "#d92d20", in_progress: "#f79009", in_review: "#2e90fa", closed: "#12b76a" };
const ZOOMS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];

export function PdfViewerPage() {
  const { t } = useTranslation(["documents", "common", "viewers"]);
  const label = useLabel();
  const { confirm, prompt } = useAsk();
  const project = useProject();
  const { user } = useAuth();
  const navigate = useNavigate();
  const { versionId } = useParams();
  const [params, setParams] = useSearchParams();
  // A document opened as its PDF rendition (/open/:vid?as=pdf) keeps that when the version changes.
  const asPdf = params.get("as") === "pdf";
  const vid = versionId!;
  const pageNum = Math.max(1, Number(params.get("page")) || 1);

  const { data: info, error: infoError } = useLoad(() => api.versionInfo(project.id, vid), [project.id, vid]);
  const { data: file } = useLoad(
    () => (info ? documentsApi.file(project.id, info.fileId) : Promise.resolve(null)),
    [project.id, info?.fileId],
  );
  const { data: markups, setData: setMarkups } = useLoad(() => api.markups(project.id, vid), [project.id, vid]);
  const { data: links, reload: reloadLinks } = useLoad(() => api.versionIssueLinks(project.id, vid), [project.id, vid]);

  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState<PDFPageProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fit, setFit] = useState(true);
  // Narrow screens (≤ 900px, CSS) hide the side panel; "Ayrıntılar" opens it as a bottom sheet.
  const [panelOpen, setPanelOpen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [stageWidth, setStageWidth] = useState(800);
  const [tool, setTool] = useState<Tool>("select");
  const [color, setColor] = useState(COLORS[0]!);
  const [width, setWidth] = useState(2);
  const [selectedId, setSelectedId] = useState<string | null>(params.get("markup"));
  const [drawing, setDrawing] = useState<MarkupShape | null>(null);
  const [textAt, setTextAt] = useState<PdfPoint | null>(null);
  const [issueFor, setIssueFor] = useState<{ markup: MarkupDto | null } | null>(null);
  const [stamp, setStamp] = useState<MarkupStamp>("approved");
  const [filter, setFilter] = useState<"all" | "published" | "drafts">("all");
  /** Where a point-by-point tool was pressed, in viewport (client) pixels: the sheet may move under the finger
   *  between pointer-down and pointer-up, so overlay pixels would turn a tap into a drag. */
  const downAt = useRef<Px | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  // Page thumbnails (open on wide screens) and Ctrl+F search (#207 P3).
  const [thumbsOpen, setThumbsOpen] = useState(() => window.innerWidth > 1100);
  const [findOpen, setFindOpen] = useState(false);
  const [hits, setHits] = useState<PdfHit[]>([]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setFindOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Load the document.
  useEffect(() => {
    let destroyed = false;
    let task: { destroy(): Promise<void> } | null = null;
    setDoc(null);
    setPage(null);
    setError(null);
    void openPdf(viewersApi.pdfUrl(project.id, vid))
      .then((result) => {
        task = result;
        if (destroyed) return void result.destroy();
        setDoc(result.doc);
      })
      .catch((e: Error) => !destroyed && setError(i18n.t("documents:compare.errors.pdf", { error: e.message })));
    return () => {
      destroyed = true;
      void task?.destroy();
    };
  }, [project.id, vid]);

  const pageCount = doc?.numPages ?? 0;
  const goTo = useCallback(
    (n: number) =>
      setParams(
        (p) => {
          p.set("page", String(n));
          return p;
        },
        { replace: true },
      ),
    [setParams],
  );

  useEffect(() => {
    if (!doc) return;
    let alive = true;
    const n = Math.min(pageNum, doc.numPages);
    void doc.getPage(n).then((p) => alive && setPage(p), (e: Error) => setError(e.message));
    return () => {
      alive = false;
    };
  }, [doc, pageNum]);

  // Track the stage width for "fit width".
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setStageWidth(el.clientWidth));
    ro.observe(el);
    setStageWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const scale = useMemo(() => {
    if (!page) return zoom;
    if (!fit) return zoom;
    const base = page.getViewport({ scale: 1 }).width;
    return Math.max(0.1, (stageWidth - 56) / base);
  }, [page, fit, zoom, stageWidth]);
  const viewport: PageViewport | null = useMemo(() => page?.getViewport({ scale }) ?? null, [page, scale]);

  // Render the page into the canvas.
  useEffect(() => {
    if (!page || !viewport || !canvas.current) return;
    const c = canvas.current;
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.floor(viewport.width * dpr);
    c.height = Math.floor(viewport.height * dpr);
    c.style.width = `${Math.floor(viewport.width)}px`;
    c.style.height = `${Math.floor(viewport.height)}px`;
    const task = page.render({
      canvas: c,
      canvasContext: c.getContext("2d")!,
      viewport,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
    });
    task.promise.catch((e: Error) => {
      if (e?.name !== "RenderingCancelledException") setError(e.message);
    });
    return () => task.cancel();
  }, [page, viewport]);

  const pr: Projection | null = useMemo(() => {
    if (!viewport) return null;
    return {
      scale: viewport.scale,
      toPx: (p) => viewport.convertToViewportPoint(p[0], p[1]) as Px,
      toPdf: (p) => {
        const [x, y] = viewport.convertToPdfPoint(p[0], p[1]) as [number, number];
        return [Math.round(x * 100) / 100, Math.round(y * 100) / 100];
      },
    };
  }, [viewport]);

  const pageMarkups = useMemo(() => (markups ?? []).filter((m) => m.page === pageNum), [markups, pageNum]);
  // The page scale comes from every visible markup of the page (also hidden by the list filter).
  const scaleShape = useMemo(() => pageScale(pageMarkups), [pageMarkups]);
  const metresPerUnit = scaleShape?.metresPerUnit ?? null;
  const listed = useMemo(
    () =>
      (markups ?? []).filter((m) =>
        filter === "published" ? m.published : filter === "drafts" ? !m.published && m.authorId === user?.id : true,
      ),
    [markups, filter, user?.id],
  );
  const selected = markups?.find((m) => m.id === selectedId) ?? null;
  const myDrafts = (markups ?? []).filter((m) => !m.published && m.authorId === user?.id);
  const linksByMarkup = useMemo(() => {
    const map = new Map<string, IssueLinkDto[]>();
    for (const l of links ?? []) if (l.kind === "markup") map.set(l.targetId, [...(map.get(l.targetId) ?? []), l]);
    return map;
  }, [links]);
  const canMarkup = !!info?.canMarkup;

  async function act(fn: () => Promise<unknown>) {
    setMsg(null);
    try {
      await fn();
    } catch (e) {
      setMsg((e as Error).message);
    }
  }

  async function save(shape: MarkupShape): Promise<MarkupDto | null> {
    let created: MarkupDto | null = null;
    await act(async () => {
      const m = await api.createMarkup(project.id, vid, { page: pageNum, shapes: [shape] });
      setMarkups([...(markups ?? []), m]);
      setSelectedId(m.id);
      created = m;
    });
    return created;
  }

  async function remove(m: MarkupDto) {
    if (!(await confirm({ title: t("viewer.deleteTitle"), message: t("viewer.deleteConfirm"), confirmLabel: t("common:actions.delete"), danger: true })))
      return;
    await act(async () => {
      await api.deleteMarkup(project.id, m.id);
      setMarkups((markups ?? []).filter((x) => x.id !== m.id));
      setSelectedId(null);
      reloadLinks();
    });
  }

  /** "Ask an RFI": the markup is published (so the answering side can open the pin) and the RFI form opens with it attached. */
  async function askRfi(m: MarkupDto) {
    await act(async () => {
      if (!m.published && m.authorId === user?.id) {
        const done = await api.publishMarkup(project.id, m.id);
        setMarkups((markups ?? []).map((x) => (x.id === done.id ? done : x)));
      }
      const first = m.shapes.find((s): s is Extract<MarkupShape, { type: "text" }> => s.type === "text")?.text.split("\n")[0]?.slice(0, 200) ?? "";
      navigate(`/projects/${project.id}/works?bolum=bilgi-talepleri&yeni=rfi&markup=${m.id}${first ? `&baslik=${encodeURIComponent(first)}` : ""}`);
    });
  }

  async function publish(list: MarkupDto[]) {
    await act(async () => {
      const done = new Map<string, MarkupDto>();
      if (list.length === 1) done.set(list[0]!.id, await api.publishMarkup(project.id, list[0]!.id));
      else for (const m of await api.publishMarkups(project.id, vid, list.map((x) => x.id))) done.set(m.id, m);
      setMarkups((markups ?? []).map((m) => done.get(m.id) ?? m));
    });
  }

  async function publishDrafts() {
    if (!myDrafts.length) return;
    const ok = await confirm({
      title: t("viewer.publishTitle"),
      message: t("viewer.publishConfirm", { count: myDrafts.length }),
      confirmLabel: t("viewer.actions.publish"),
    });
    if (ok) await publish(myDrafts);
  }

  /** Sets the page scale to a drawing scale 1:ratio (no calibration line). */
  function setRatio(ratio: number) {
    void save({ type: "scale", color: "#1f4e79", width: 1, metresPerUnit: metresPerUnitForRatio(ratio), ratio });
  }

  /** Asks the real length of a drawn calibration line and saves the page scale. */
  async function calibrate(from: PdfPoint, to: PdfPoint) {
    const answer = await prompt({
      title: t("viewer.scale.calibrateTitle"),
      message: t("viewer.scale.calibrateMessage"),
      confirmLabel: t("common:actions.save"),
    });
    if (answer == null) return;
    const metres = Number(answer.trim().replace(/\s/g, "").replace(",", "."));
    const mpu = Number.isFinite(metres) ? metresPerUnitFromLine(from, to, metres) : null;
    if (!mpu) {
      setMsg(t("viewer.scale.invalid"));
      return;
    }
    await save({ type: "scale", color: "#1f4e79", width: 1, metresPerUnit: mpu, from, to });
  }

  /** Ends a point-by-point drawing (polyline, measurement, area). */
  function finishMulti() {
    const d = drawing;
    setDrawing(null);
    downAt.current = null;
    if (!d || !pr || (d.type !== "polyline" && d.type !== "measure")) return;
    // Drop the moving point and points closer than 3 px to the one before (double-click).
    const pts: PdfPoint[] = [];
    for (const p of d.points.slice(0, -1)) {
      const prev = pts[pts.length - 1];
      if (prev) {
        const a = pr.toPx(prev);
        const b = pr.toPx(p);
        if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 3) continue;
      }
      pts.push(p);
    }
    const closed = d.type === "measure" ? !!d.area : !!d.closed;
    if (pts.length < (closed ? 3 : 2)) return;
    void save({ ...d, points: pts });
  }

  // Keyboard: Delete removes the selected own markup, Esc cancels, PageUp/PageDown turn pages.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest("input, textarea, select")) return;
      if (e.key === "Escape") {
        setDrawing(null);
        setTool("select");
      } else if (e.key === "Enter" && drawing && (drawing.type === "polyline" || drawing.type === "measure")) {
        e.preventDefault();
        finishMulti();
      } else if (e.key === "Backspace" && drawing && (drawing.type === "polyline" || drawing.type === "measure")) {
        e.preventDefault();
        // Remove the last fixed point; the moving point stays.
        if (drawing.points.length <= 2) setDrawing(null);
        else setDrawing({ ...drawing, points: [...drawing.points.slice(0, -2), drawing.points[drawing.points.length - 1]!] });
      } else if ((e.key === "Delete" || e.key === "Backspace") && selected && selected.authorId === user?.id && canMarkup) {
        void remove(selected);
      } else if (e.key === "PageDown" && pageNum < pageCount) goTo(pageNum + 1);
      else if (e.key === "PageUp" && pageNum > 1) goTo(pageNum - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Changing the tool drops an unfinished drawing.
  useEffect(() => {
    setDrawing(null);
    downAt.current = null;
  }, [tool]);

  function pointerPx(e: ReactPointerEvent<SVGSVGElement>): Px {
    const r = e.currentTarget.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  function onPointerDown(e: ReactPointerEvent<SVGSVGElement>) {
    if (!pr || e.button !== 0) return;
    if (tool === "select") {
      setSelectedId(null);
      return;
    }
    if (!canMarkup) return;
    const p = pr.toPdf(pointerPx(e));
    if (tool === "pin") {
      // One click: the pin is saved as a markup and the issue dialog opens for it.
      e.preventDefault();
      setTool("select");
      void save({ type: "pin", color: "#d92d20", width: 2, at: p }).then((m) => m && setIssueFor({ markup: m }));
      return;
    }
    if (tool === "text") {
      // Let the pointer-up finish before the editor takes focus.
      e.preventDefault();
      setTextAt(p);
      return;
    }
    if (tool === "stamp") {
      e.preventDefault();
      const note = `${user?.name ?? ""} · ${formatDate(new Date().toISOString())}`.trim();
      void save({ type: "stamp", color: stampColour(stamp), width: 2, at: p, stamp, note, size: 16 });
      return;
    }
    if (MULTI_POINT.has(tool)) {
      e.preventDefault();
      downAt.current = [e.clientX, e.clientY];
      if (drawing && (drawing.type === "polyline" || drawing.type === "measure")) {
        // Fix the moving point here and start a new moving point.
        setDrawing({ ...drawing, points: [...drawing.points.slice(0, -1), p, p] });
      } else if (tool === "polyline") setDrawing({ type: "polyline", color, width, points: [p, p] });
      else setDrawing({ type: "measure", color, width, points: [p, p], ...(tool === "area" ? { area: true } : {}) });
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    if (tool === "pen") setDrawing({ type: "pen", color, width, points: [p] });
    else if (tool === "highlight") setDrawing({ type: "highlight", color: color === COLORS[0] ? "#fdb022" : color, width: HIGHLIGHT_WIDTH, points: [p] });
    else if (tool === "scale") setDrawing({ type: "scale", color: "#1f4e79", width: 1, metresPerUnit: metresPerUnit ?? METRES_PER_PDF_POINT, from: p, to: p });
    else if (tool === "rect" || tool === "cloud" || tool === "arrow") setDrawing({ type: tool, color, width, from: p, to: p });
  }

  function onPointerMove(e: ReactPointerEvent<SVGSVGElement>) {
    if (!drawing || !pr) return;
    const px = pointerPx(e);
    const p = pr.toPdf(px);
    if (drawing.type === "pen" || drawing.type === "highlight") {
      const last = pr.toPx(drawing.points[drawing.points.length - 1]!);
      if (Math.hypot(px[0] - last[0], px[1] - last[1]) < 2) return;
      setDrawing({ ...drawing, points: [...drawing.points, p] });
    } else if (drawing.type === "polyline" || drawing.type === "measure") {
      setDrawing({ ...drawing, points: [...drawing.points.slice(0, -1), p] });
    } else if ("to" in drawing) {
      setDrawing({ ...drawing, to: p });
    }
  }

  function onPointerUp(e: ReactPointerEvent<SVGSVGElement>) {
    if (!drawing || !pr) return;
    if (drawing.type === "polyline" || drawing.type === "measure") {
      // A drag with the measuring tool is a distance at once; clicks go on adding points.
      const start = downAt.current;
      if (drawing.type === "measure" && !drawing.area && drawing.points.length === 2 && start && Math.hypot(e.clientX - start[0], e.clientY - start[1]) > 6) {
        const shape = { ...drawing, points: [drawing.points[0]!, pr.toPdf(pointerPx(e))] };
        setDrawing(null);
        downAt.current = null;
        void save(shape);
      }
      return;
    }
    let shape = drawing;
    // Keep the end point of a stroke even when no move event arrived for it.
    if (shape.type === "pen" || shape.type === "highlight") shape = { ...shape, points: [...shape.points, pr.toPdf(pointerPx(e))] };
    setDrawing(null);
    const box = shapeBox(shape, pr);
    if (Math.max(box.w, box.h) < 4 || ((shape.type === "pen" || shape.type === "highlight") && shape.points.length < 2)) return;
    if (shape.type === "scale") {
      if (shape.from && shape.to) void calibrate(shape.from, shape.to);
      return;
    }
    void save(shape);
  }

  function commitText(text: string) {
    const at = textAt;
    setTextAt(null);
    if (!at || !text.trim()) return;
    const size = WIDTHS.find((w) => w.value === width)?.text ?? 14;
    void save({ type: "text", color, width, at, text: text.trim(), size });
  }

  const versions = file?.versions ?? [];
  const versionLinks = (links ?? []).filter((l) => l.kind === "version");

  if (infoError) return <div className="page error">{infoError}</div>;

  return (
    <div className="vw">
      {info && (
        <ViewerHeader
          fileId={info.fileId}
          fileName={info.fileName}
          folderId={info.folderId}
          version={info.version}
          currentVersion={info.currentVersion}
          versionId={vid}
          canDownload={info.canDownload}
        >
          <span className="badge info">PDF</span>
          <button type="button" className={`small${thumbsOpen ? " on" : ""}`} aria-pressed={thumbsOpen} onClick={() => setThumbsOpen((x) => !x)} data-testid="pdf-thumbs-toggle">
            {t("viewers:pdf.thumbnails")}
          </button>
          <button type="button" className={`small${findOpen ? " on" : ""}`} aria-pressed={findOpen} onClick={() => setFindOpen((x) => !x)} title={t("viewers:pdf.find.hint")}>
            <Icon name="search" /> {t("viewers:pdf.find.open")}
          </button>
        </ViewerHeader>
      )}
      <div className="vw-body">
    <div className="viewer no-right pdf-viewer">
      {panelOpen && <div className="viewer-sheet-backdrop" onClick={() => setPanelOpen(false)} />}
      <aside className={`panel left${panelOpen ? " sheet-open" : ""}`} aria-label={t("viewer.details")}>
        <div className="viewer-sheet-head">
          <strong>{t("viewer.details")}</strong>
          <div className="spacer" />
          <button className="primary small" onClick={() => setPanelOpen(false)}>
            {t("common:actions.ok")}
          </button>
        </div>
        <div className="row" style={{ alignItems: "flex-start" }}>
          <h3 style={{ margin: 0, wordBreak: "break-all", flex: 1 }}>{info?.fileName ?? "…"}</h3>
        </div>
        {info && (
          <div className="row wrap small" style={{ margin: "8px 0" }}>
            <select
              value={vid}
              onChange={(e) => navigate(`/projects/${project.id}/open/${e.target.value}${asPdf ? "?as=pdf" : ""}`)}
              style={{ width: "auto" }}
              aria-label={t("columns.version")}
            >
              {(versions.length ? versions : [{ id: vid, version: info.version }]).map((v) => (
                <option key={v.id} value={v.id}>
                  {v.version === info.currentVersion ? t("compare.header.currentVersion", { version: v.version }) : `V${v.version}`}
                </option>
              ))}
            </select>
            {info.canDownload && (
              <a className="btn" href={documentsApi.downloadUrl(project.id, vid)}>
                {t("viewer.actions.download")}
              </a>
            )}
            <Link className="btn" to={`/projects/${project.id}/files/${info.folderId}`}>
              {t("common:fields.folder")}
            </Link>
            {webCapability("cost.takeoff") && (
              <Link className="btn" to={`/projects/${project.id}/takeoff/${vid}${pageNum > 1 ? `?page=${pageNum}` : ""}`} title={t("viewer.takeoffHint")}>
                {t("viewer.actions.takeoff")}
              </Link>
            )}
            {versions.some((v) => v.version < info.version) && (
              <Link className="btn" to={`/projects/${project.id}/compare?to=${vid}`} title={t("viewer.compareHint")}>
                {t("drawer.actions.compareRevision")}
              </Link>
            )}
          </div>
        )}
        {info && info.version !== info.currentVersion && (
          <p className="notice small">{t("viewer.oldVersion", { version: info.version, current: info.currentVersion })}</p>
        )}
        {!canMarkup && info && <p className="muted small">{t("viewer.noMarkupPermission")}</p>}
        {msg && <p className="error small">{msg}</p>}

        {selected && (
          <div className="card" style={{ padding: 10, margin: "10px 0" }}>
            <div className="row">
              <strong className="small">{t("viewer.selected.heading")}</strong>
              <div className="spacer" />
              <span className={`badge ${selected.published ? "ok" : "warn"}`}>{selected.published ? t("viewer.status.published") : t("viewer.status.draft")}</span>
            </div>
            <div className="small muted" style={{ margin: "4px 0 8px" }}>
              {markupSummary(selected, selected.page === pageNum ? metresPerUnit : pageScale((markups ?? []).filter((x) => x.page === selected.page))?.metresPerUnit ?? null)} · {selected.authorName} · {formatDate(selected.createdAt)}
            </div>
            <div className="row wrap">
              {selected.authorId === user?.id && canMarkup && !selected.published && (
                <button className="small primary" onClick={() => void publish([selected])}>
                  {t("viewer.actions.publish")}
                </button>
              )}
              <button className="small" onClick={() => setIssueFor({ markup: selected })}>
                {t("viewer.actions.createIssue")}
              </button>
              {(project.modules?.rfi ?? false) && (
                <button className="small" onClick={() => void askRfi(selected)}>
                  {t("viewer.actions.askRfi")}
                </button>
              )}
              {selected.authorId === user?.id && canMarkup && (
                <button className="small danger" onClick={() => void remove(selected)}>
                  {t("common:actions.delete")}
                </button>
              )}
            </div>
            {(linksByMarkup.get(selected.id) ?? []).map((l) => (
              <div key={l.id} className="small" style={{ marginTop: 6 }}>
                <Link to={`/projects/${project.id}/issues/${l.issueId}`}>
                  #{l.issue?.number} {l.issue?.title}
                </Link>
              </div>
            ))}
          </div>
        )}

        <div className="row" style={{ marginTop: 12 }}>
          <h3 style={{ margin: 0 }}>{t("viewer.markups.heading")}</h3>
          <div className="spacer" />
          {myDrafts.length > 0 && canMarkup && (
            <button className="small" onClick={() => void publishDrafts()} title={t("viewer.publishDraftsHint")}>
              {t("viewer.actions.publishDrafts", { count: myDrafts.length })}
            </button>
          )}
        </div>
        {(markups?.length ?? 0) > 0 && (
          <div className="seg small" role="group" aria-label={t("viewer.filter.label")} style={{ margin: "6px 0" }}>
            {(["all", "published", "drafts"] as const).map((f) => (
              <button key={f} className={`small${filter === f ? " active" : ""}`} aria-pressed={filter === f} onClick={() => setFilter(f)}>
                {t(`viewer.filter.${f}`)}
              </button>
            ))}
          </div>
        )}
        {markups?.length === 0 && <p className="muted small">{canMarkup ? t("viewer.markups.emptyCanDraw") : t("viewer.markups.empty")}</p>}
        {(markups?.length ?? 0) > 0 && listed.length === 0 && <p className="muted small">{t("viewer.filter.none")}</p>}
        {listed.map((m) => (
          <div
            key={m.id}
            className="model-item small"
            style={{ cursor: "pointer", background: m.id === selectedId ? "var(--primary-soft)" : undefined }}
            onClick={() => {
              setSelectedId(m.id);
              setTool("select");
              if (m.page !== pageNum) goTo(m.page);
            }}
          >
            <span style={{ width: 10, height: 10, borderRadius: 2, background: m.shapes[0]?.color, marginTop: 3, flexShrink: 0 }} />
            <div style={{ flex: 1 }}>
              <div>
                {markupSummary(m, m.page === pageNum ? metresPerUnit : pageScale((markups ?? []).filter((x) => x.page === m.page))?.metresPerUnit ?? null)}
                {m.shapes[0]?.type === "text" && <span className="muted"> “{m.shapes[0].text.slice(0, 40)}”</span>}
              </div>
              <div className="muted">
                {t("compare.ai.pageShort", { page: m.page })} · {m.authorName} {!m.published && <span className="badge warn">{t("viewer.status.draft")}</span>}
                {(linksByMarkup.get(m.id)?.length ?? 0) > 0 && <span className="badge info">⚑ {linksByMarkup.get(m.id)!.length}</span>}
              </div>
            </div>
          </div>
        ))}

        <h3 style={{ marginTop: 16 }}>{t("viewer.links.heading")}</h3>
        {(links ?? []).length === 0 && <p className="muted small">{t("viewer.links.empty")}</p>}
        {[...versionLinks, ...(links ?? []).filter((l) => l.kind === "markup")].map((l) => (
          <Link key={l.id} to={`/projects/${project.id}/issues/${l.issueId}`} className="model-item small" style={{ color: "inherit" }}>
            <span style={{ width: 10, height: 10, borderRadius: 5, background: STATUS_COLORS[l.issue?.status ?? "open"], marginTop: 3, flexShrink: 0 }} />
            <div>
              <strong>#{l.issue?.number}</strong> {l.issue?.title}
              <div className="muted">
                {l.issue && label("issueStatus", l.issue.status)} · {l.kind === "markup" ? t("viewer.links.markup") : t("viewer.links.version")}
              </div>
            </div>
          </Link>
        ))}
        <button className="small" style={{ marginTop: 8 }} onClick={() => setIssueFor({ markup: null })}>
          {t("viewer.actions.issueOnVersion")}
        </button>
      </aside>

      <div className="canvas-wrap pdf-wrap">
        <div className="pdf-toolbar">
          <button className="small narrow-only-btn" onClick={() => setPanelOpen(true)} aria-haspopup="dialog">
            {t("viewer.actions.details")}
          </button>
          <button className="small" disabled={pageNum <= 1} onClick={() => goTo(pageNum - 1)} aria-label={t("compare.stage.previousPage")}>
            ◀
          </button>
          <input
            className="pdf-page-input"
            value={pageNum}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (n >= 1 && n <= pageCount) goTo(n);
            }}
            aria-label={t("viewer.page")}
          />
          <span className="muted small">/ {pageCount || "…"}</span>
          <button className="small" disabled={!pageCount || pageNum >= pageCount} onClick={() => goTo(pageNum + 1)} aria-label={t("compare.stage.nextPage")}>
            ▶
          </button>
          <span className="pdf-sep" />
          <button
            className="small"
            onClick={() => {
              setFit(false);
              setZoom(ZOOMS.slice().reverse().find((z) => z < scale - 0.01) ?? ZOOMS[0]!);
            }}
            aria-label={t("compare.stage.zoomOut")}
          >
            −
          </button>
          <span className="small" style={{ minWidth: 44, textAlign: "center" }}>
            {Math.round(scale * 100)}%
          </span>
          <button
            className="small"
            onClick={() => {
              setFit(false);
              setZoom(ZOOMS.find((z) => z > scale + 0.01) ?? ZOOMS[ZOOMS.length - 1]!);
            }}
            aria-label={t("compare.stage.zoomIn")}
          >
            +
          </button>
          <button className={`small${fit ? " active" : ""}`} onClick={() => setFit(true)}>
            {t("viewer.actions.fitWidth")}
          </button>
          <span className="pdf-sep" />
          {[...TOOLS, null, ...MEASURE_TOOLS].map((item, i) =>
            item ? (
              <button
                key={item.id}
                className={`small tool${tool === item.id ? " active" : ""}`}
                title={t(item.labelKey)}
                aria-label={t(item.labelKey)}
                aria-pressed={tool === item.id}
                disabled={item.id !== "select" && !canMarkup}
                onClick={() => setTool(item.id)}
              >
                <Icon name={item.icon} /> <span className="tool-label">{t(item.labelKey)}</span>
              </button>
            ) : (
              <span key={`sep${i}`} className="pdf-sep" />
            ),
          )}
          {canMarkup && tool === "stamp" && (
            <select value={stamp} onChange={(e) => setStamp(e.target.value as MarkupStamp)} style={{ width: "auto", padding: "2px 6px" }} aria-label={t("viewer.stampKind")}>
              {MARKUP_STAMPS.map((k) => (
                <option key={k} value={k}>
                  {stampLabel(k)}
                </option>
              ))}
            </select>
          )}
          {/* Shown (disabled) as soon as a point-by-point tool is chosen: appearing on the first tap would reflow the
              toolbar and move the sheet under the finger (44 px touch buttons on phones). */}
          {canMarkup && MULTI_POINT.has(tool) && (
            <button className="small primary" onClick={finishMulti} disabled={!drawing || (drawing.type !== "polyline" && drawing.type !== "measure")} data-testid="pdf-finish">
              {t("viewer.actions.finish")}
            </button>
          )}
          {(scaleShape || canMarkup) && (
            <select
              className="pdf-scale"
              value=""
              disabled={!canMarkup}
              onChange={(e) => {
                const v = e.target.value;
                if (v === "calibrate") setTool("scale");
                else if (v) setRatio(Number(v));
              }}
              aria-label={t("viewer.scale.label")}
              title={t("viewer.scale.hint")}
              style={{ width: "auto", padding: "2px 6px" }}
            >
              <option value="">{scaleShape ? t("viewer.scale.current", { scale: formatScale(scaleShape) }) : t("viewer.scale.none")}</option>
              <option value="calibrate">{t("viewer.scale.calibrate")}</option>
              {SCALE_RATIOS.map((r) => (
                <option key={r} value={r}>
                  1:{formatNumber(r, { useGrouping: false })}
                </option>
              ))}
            </select>
          )}
          {canMarkup && myDrafts.length > 0 && (
            <button className="small pdf-drafts" onClick={() => void publishDrafts()} title={t("viewer.publishDraftsHint")} data-testid="pdf-publish-drafts">
              {t("viewer.actions.publishDrafts", { count: myDrafts.length })}
            </button>
          )}
          {canMarkup && (
            <>
              <span className="pdf-sep" />
              {COLORS.map((c) => (
                <button
                  key={c}
                  className={`swatch${color === c ? " active" : ""}`}
                  style={{ background: c }}
                  onClick={() => setColor(c)}
                  aria-label={t("viewer.colour", { colour: c })}
                />
              ))}
              <select value={width} onChange={(e) => setWidth(Number(e.target.value))} style={{ width: "auto", padding: "2px 6px" }} aria-label={t("viewer.width")}>
                {WIDTHS.map((w) => (
                  <option key={w.value} value={w.value}>
                    {t(w.labelKey)}
                  </option>
                ))}
              </select>
            </>
          )}
        </div>
        {findOpen && doc && <PdfFind doc={doc} page={pageNum} onPage={goTo} onHits={setHits} onClose={() => setFindOpen(false)} />}
        <div className="pdf-body">
        {thumbsOpen && doc && <PdfThumbnails doc={doc} page={pageNum} onPage={goTo} />}
        <div ref={stage} className="pdf-stage">
          {error && <p className="error" style={{ margin: 16 }}>{error}</p>}
          {!doc && !error && <p className="muted" style={{ margin: 16 }}>{t("pdfPages.loading")}</p>}
          <div className="pdf-sheet" style={viewport ? { width: Math.floor(viewport.width), height: Math.floor(viewport.height) } : { display: "none" }}>
            <canvas ref={canvas} />
            {viewport && hits.length > 0 && <PdfHitLayer hits={hits} page={pageNum} viewport={viewport} />}
            {pr && viewport && (
              <svg
                className={`pdf-overlay tool-${tool}`}
                width={Math.floor(viewport.width)}
                height={Math.floor(viewport.height)}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onDoubleClick={(e) => {
                  if (!drawing || (drawing.type !== "polyline" && drawing.type !== "measure")) return;
                  e.preventDefault();
                  finishMulti();
                }}
              >
                {pageMarkups.map((m) => (
                  <g
                    key={m.id}
                    opacity={m.published ? 1 : 0.75}
                    style={{ cursor: tool === "select" ? "pointer" : undefined }}
                    onPointerDown={(e) => {
                      if (tool !== "select") return;
                      e.stopPropagation();
                      setSelectedId(m.id);
                    }}
                  >
                    {m.shapes.map((s, i) => (
                      <ShapeSvg key={i} shape={s} pr={pr} hit={tool === "select"} metresPerUnit={metresPerUnit} />
                    ))}
                  </g>
                ))}
                {selected && selected.page === pageNum && <SelectionBox markup={selected} pr={pr} />}
                {drawing && <ShapeSvg shape={drawing} pr={pr} metresPerUnit={metresPerUnit} />}
              </svg>
            )}
            {pr && textAt && (
              <textarea
                autoFocus
                className="pdf-text-editor"
                placeholder={t("viewer.textPlaceholder")}
                style={{
                  left: pr.toPx(textAt)[0],
                  top: pr.toPx(textAt)[1],
                  color,
                  fontSize: (WIDTHS.find((w) => w.value === width)?.text ?? 14) * pr.scale,
                }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    commitText(e.currentTarget.value);
                  } else if (e.key === "Escape") setTextAt(null);
                }}
                onBlur={(e) => commitText(e.currentTarget.value)}
              />
            )}
            {pr &&
              pageMarkups.map((m) => {
                const l = linksByMarkup.get(m.id);
                if (!l?.length) return null;
                const b = unionBox(m.shapes.map((s) => shapeBox(s, pr)));
                return (
                  <div key={m.id} className="pdf-issue-badges" style={{ left: b.x + b.w, top: b.y - 10 }}>
                    {l.map((x) => (
                      <Link
                        key={x.id}
                        to={`/projects/${project.id}/issues/${x.issueId}`}
                        className="badge"
                        style={{ background: STATUS_COLORS[x.issue?.status ?? "open"], color: "#fff", borderColor: "transparent" }}
                        title={`${x.issue?.title ?? ""} (${x.issue ? label("issueStatus", x.issue.status) : ""})`}
                      >
                        #{x.issue?.number}
                      </Link>
                    ))}
                  </div>
                );
              })}
          </div>
        </div>
        </div>
      </div>

      {issueFor && info && (
        <MarkupIssueDialogComponent
          markup={issueFor.markup}
          fileName={info.fileName}
          version={info.version}
          versionId={vid}
          page={issueFor.markup?.page ?? pageNum}
          onClose={() => setIssueFor(null)}
          onCreated={(published) => {
            if (published) setMarkups((markups ?? []).map((m) => (m.id === published.id ? published : m)));
            reloadLinks();
          }}
        />
      )}
    </div>
      </div>
    </div>
  );
}

/** Shape names of a markup, with measurement values and stamp words. */
function markupSummary(m: MarkupDto, metresPerUnit: number | null): string {
  return m.shapes
    .map((s) => {
      const name = i18n.t(SHAPE_LABEL_KEYS[s.type]);
      if (s.type === "measure") return `${name}: ${formatMeasure(s, metresPerUnit)}`;
      if (s.type === "scale") return `${name}: ${formatScale(s)}`;
      if (s.type === "stamp") return `${name}: ${stampLabel(s.stamp)}`;
      return name;
    })
    .join(", ");
}

function SelectionBox({ markup, pr }: { markup: MarkupDto; pr: Projection }) {
  const b = unionBox(markup.shapes.map((s) => shapeBox(s, pr)));
  const pad = 6;
  return (
    <rect
      x={b.x - pad}
      y={b.y - pad}
      width={b.w + pad * 2}
      height={b.h + pad * 2}
      fill="none"
      stroke="#2e90fa"
      strokeWidth={1.5}
      strokeDasharray="5 4"
      pointerEvents="none"
    />
  );
}

/** Same dialog as components/MarkupIssueDialog (kept exported from here for older imports). */
export { MarkupIssueDialog } from "../components/MarkupIssueDialog";
