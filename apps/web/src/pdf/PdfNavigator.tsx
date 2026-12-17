/**
 * PDF viewer extras (#207 P3): a page thumbnails strip and Ctrl+F text search. Both work on the
 * pdf.js document the viewer already has open; nothing extra is fetched from the server.
 * - Thumbnails render lazily (when scrolled into view), one at a time.
 * - Search reads each page's text layer once, lists the pages with hits, and gives the hit
 *   rectangles of the current page in PDF user space for the viewer to highlight.
 */
import { Icon } from "../shared/ui/Icon";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PDFDocumentProxy, PageViewport } from "pdfjs-dist";
import { renderPage } from "./pdfjs";

/** A hit: page and rectangle in PDF user space [x0, y0, x1, y1]. */
export interface PdfHit {
  page: number;
  rect: [number, number, number, number];
}

const THUMB_WIDTH = 120;

export function PdfThumbnails({ doc, page, onPage }: { doc: PDFDocumentProxy; page: number; onPage(n: number): void }) {
  const { t } = useTranslation("viewers");
  const pages = useMemo(() => Array.from({ length: doc.numPages }, (_, i) => i + 1), [doc]);
  const list = useRef<HTMLDivElement>(null);
  // Keep the current page in view.
  useEffect(() => {
    list.current?.querySelector(`[data-page="${page}"]`)?.scrollIntoView({ block: "nearest" });
  }, [page]);
  return (
    <div className="pdf-thumbs" ref={list} role="listbox" aria-label={t("pdf.thumbnails")} data-testid="pdf-thumbnails">
      {pages.map((n) => (
        <Thumb key={n} doc={doc} n={n} active={n === page} onClick={() => onPage(n)} label={t("pdf.page", { page: n })} />
      ))}
    </div>
  );
}

/** Thumbnails of one document render one after the other. */
let queue: Promise<unknown> = Promise.resolve();

function Thumb({ doc, n, active, onClick, label }: { doc: PDFDocumentProxy; n: number; active: boolean; onClick(): void; label: string }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let alive = true;
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      io.disconnect();
      queue = queue.then(async () => {
        if (!alive) return;
        try {
          const p = await doc.getPage(n);
          const scale = (THUMB_WIDTH * Math.min(2, window.devicePixelRatio || 1)) / p.getViewport({ scale: 1 }).width;
          const c = await renderPage(p, scale);
          if (alive) setSrc(c.toDataURL("image/jpeg", 0.7));
        } catch {
          // A page that cannot be rendered keeps its number only.
        }
      });
    }, { rootMargin: "200px" });
    io.observe(el);
    return () => {
      alive = false;
      io.disconnect();
    };
  }, [doc, n]);
  return (
    <button ref={ref} type="button" role="option" aria-selected={active} className={`pdf-thumb${active ? " active" : ""}`} onClick={onClick} data-page={n} aria-label={label}>
      {src ? <img src={src} alt="" /> : <span className="pdf-thumb-blank" />}
      <span className="pdf-thumb-no">{n}</span>
    </button>
  );
}

/** Case and Turkish-dotted-I insensitive folding for search. */
function fold(s: string): string {
  return s.replace(/[İIı]/g, "i").toLocaleLowerCase("tr-TR");
}

interface PageText {
  items: { str: string; transform: number[]; width: number; height: number }[];
}

/**
 * Ctrl+F in the PDF viewer: the search box, the hit count and previous / next. `onHits` gets the
 * hits of every page (rectangles in PDF user space); `onPage` moves to a page with a hit.
 */
export function PdfFind({ doc, page, onPage, onHits, onClose }: { doc: PDFDocumentProxy; page: number; onPage(n: number): void; onHits(h: PdfHit[]): void; onClose(): void }) {
  const { t } = useTranslation("viewers");
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<PdfHit[] | null>(null);
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const cache = useRef(new Map<number, PageText>());
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => input.current?.focus(), []);
  useEffect(() => () => onHits([]), [onHits]);

  // Search after a short pause; every page's text is read once per document.
  useEffect(() => {
    const term = fold(q.trim());
    if (term.length < 2) {
      setHits(null);
      onHits([]);
      return;
    }
    let alive = true;
    const timer = setTimeout(async () => {
      setBusy(true);
      const found: PdfHit[] = [];
      for (let n = 1; n <= doc.numPages && alive; n++) {
        let text = cache.current.get(n);
        if (!text) {
          try {
            const p = await doc.getPage(n);
            text = (await p.getTextContent()) as unknown as PageText;
          } catch {
            text = { items: [] };
          }
          cache.current.set(n, text);
        }
        for (const it of text.items) {
          if (!it.str) continue;
          const s = fold(it.str);
          let at = s.indexOf(term);
          while (at >= 0) {
            // Position inside the item by the share of characters (good enough for a highlight).
            const x = it.transform[4]!;
            const y = it.transform[5]!;
            const h = Math.abs(it.height || it.transform[3]! || 10);
            const per = it.width / Math.max(1, it.str.length);
            found.push({ page: n, rect: [x + per * at, y - h * 0.2, x + per * (at + term.length), y + h] });
            at = s.indexOf(term, at + term.length);
          }
        }
      }
      if (!alive) return;
      setBusy(false);
      setHits(found);
      onHits(found);
      const first = found.findIndex((h) => h.page >= page);
      const i = first >= 0 ? first : 0;
      setIndex(i);
      if (found[i] && found[i]!.page !== page) onPage(found[i]!.page);
    }, 250);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, doc]);

  const go = (d: number) => {
    if (!hits?.length) return;
    const i = (index + d + hits.length) % hits.length;
    setIndex(i);
    onPage(hits[i]!.page);
  };

  return (
    <div className="pdf-find row" role="search" data-testid="pdf-find">
      <input
        ref={input}
        type="search"
        value={q}
        placeholder={t("pdf.find.placeholder")}
        aria-label={t("pdf.find.placeholder")}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            go(e.shiftKey ? -1 : 1);
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          }
        }}
      />
      <span className="small muted pdf-find-count" aria-live="polite" data-testid="pdf-find-count">
        {busy ? t("pdf.find.searching") : hits ? (hits.length ? t("pdf.find.count", { index: index + 1, count: hits.length }) : t("pdf.find.none")) : ""}
      </span>
      <button type="button" className="small" onClick={() => go(-1)} disabled={!hits?.length} aria-label={t("pdf.find.previous")}>
        ↑
      </button>
      <button type="button" className="small" onClick={() => go(1)} disabled={!hits?.length} aria-label={t("pdf.find.next")}>
        ↓
      </button>
      <button type="button" className="small ghost" onClick={onClose} aria-label={t("pdf.find.close")}>
        <Icon name="close" />
      </button>
    </div>
  );
}

/** Highlights of the hits on the page shown (inside the page overlay). */
export function PdfHitLayer({ hits, page, viewport }: { hits: PdfHit[]; page: number; viewport: PageViewport }) {
  const mine = hits.filter((h) => h.page === page);
  if (!mine.length) return null;
  return (
    <svg className="pdf-hits" width={Math.floor(viewport.width)} height={Math.floor(viewport.height)} aria-hidden="true" data-testid="pdf-hits">
      {mine.map((h, i) => {
        const [x0, y0] = viewport.convertToViewportPoint(h.rect[0], h.rect[1]) as [number, number];
        const [x1, y1] = viewport.convertToViewportPoint(h.rect[2], h.rect[3]) as [number, number];
        return <rect key={i} x={Math.min(x0, x1)} y={Math.min(y0, y1)} width={Math.abs(x1 - x0)} height={Math.abs(y1 - y0)} />;
      })}
    </svg>
  );
}
