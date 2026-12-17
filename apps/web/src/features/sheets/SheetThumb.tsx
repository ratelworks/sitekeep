/**
 * Sheet thumbnail: the image the server made of the page (sheets/thumbnails.ts) when it exists.
 * Otherwise (not made yet, or the image fails) the page is rendered in the browser with pdf.js from
 * the version's PDF (the same file the PDF viewer opens), when the card scrolls into view. Documents
 * are shared between the pages of one version and rendered two at a time; DWG/DXF sheets show their
 * format instead.
 */
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DrawingSheetDto } from "@sitekeep/shared";
import { openPdf, renderPage } from "../../pdf/pdfjs";
import { viewersApi } from "../../shared/api/api-viewers";
import { sheetsApi } from "./api";

type OpenDoc = Awaited<ReturnType<typeof openPdf>>;

const docs = new Map<string, Promise<OpenDoc>>();
const images = new Map<string, string>();
let running = 0;
const waiting: (() => void)[] = [];

async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= 2) await new Promise<void>((resolve) => waiting.push(resolve));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

/** Releases the PDFs opened for thumbnails (called when the sheets page closes). */
export function releaseThumbnails(): void {
  for (const p of docs.values()) void p.then((d) => d.destroy()).catch(() => undefined);
  docs.clear();
}

/** A PDF that does not open or render in this time ends in the placeholder instead of an empty frame. */
const THUMB_TIMEOUT_MS = 25_000;

function withTimeout<T>(p: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("thumbnail timeout")), THUMB_TIMEOUT_MS);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

async function thumbnail(pid: string, sheet: DrawingSheetDto, width: number): Promise<string> {
  const key = `${sheet.versionId}:${sheet.page}:${width}`;
  const hit = images.get(key);
  if (hit) return hit;
  return slot(() => withTimeout(render(pid, sheet, width, key)));
}

async function render(pid: string, sheet: DrawingSheetDto, width: number, key: string): Promise<string> {
  {
    let doc = docs.get(sheet.versionId);
    if (!doc) {
      doc = openPdf(viewersApi.pdfUrl(pid, sheet.versionId));
      docs.set(sheet.versionId, doc);
      doc.catch(() => docs.delete(sheet.versionId));
    }
    const { doc: pdf } = await doc;
    const page = await pdf.getPage(Math.min(sheet.page, pdf.numPages));
    const base = page.getViewport({ scale: 1 });
    const canvas = await renderPage(page, (width * Math.min(window.devicePixelRatio || 1, 2)) / base.width);
    page.cleanup();
    const url = canvas.toDataURL("image/jpeg", 0.8);
    images.set(key, url);
    return url;
  }
}

export function SheetThumb({ pid, sheet, width = 220 }: { pid: string; sheet: DrawingSheetDto; width?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [src, setSrc] = useState<string | null>(images.get(`${sheet.versionId}:${sheet.page}:${width}`) ?? null);
  const [failed, setFailed] = useState(false);
  // The server's image first; on an error the browser renders the page instead.
  const [serverFailed, setServerFailed] = useState(false);
  const server = sheet.thumbnail && !serverFailed;
  const pdf = sheet.format === "pdf";
  const { t } = useTranslation("sheets");

  useEffect(() => {
    if (!pdf || src || server) return;
    const el = ref.current;
    if (!el) return;
    let alive = true;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        thumbnail(pid, sheet, width).then(
          (url) => alive && setSrc(url),
          () => alive && setFailed(true),
        );
      },
      { rootMargin: "200px" },
    );
    io.observe(el);
    return () => {
      alive = false;
      io.disconnect();
    };
  }, [pid, sheet, width, pdf, src, server]);

  return (
    <div ref={ref} className="sheet-thumb" data-testid="sheet-thumb">
      {server ? (
        <img src={sheetsApi.thumbnailUrl(pid, sheet.id)} alt="" loading="lazy" decoding="async" data-source="server" onError={() => setServerFailed(true)} />
      ) : src ? (
        <img src={src} alt="" />
      ) : (
        <span
          className={`sheet-thumb-placeholder${pdf && !failed ? " loading skeleton" : ""}`}
          title={failed ? t("thumb.unavailable") : undefined}
        >
          <span className="sheet-thumb-format">{sheet.format.toUpperCase()}</span>
        </span>
      )}
    </div>
  );
}
