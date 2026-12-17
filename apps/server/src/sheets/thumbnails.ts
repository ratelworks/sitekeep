/**
 * Sheet thumbnails made on the server (docs/features/SHEETS.md#thumbnails): every sheet page of a PDF
 * version rendered once at a small width as JPEG, in the bulk job lane, after the sheets were read.
 * The images of one version are stored as one object (the storage interface, local disk or object
 * storage) with each page's byte range in the preview row (version_previews, kind "thumbs"), so
 * purging the file removes them with the other previews. The browser renders the page itself with
 * pdf.js only while a version has no thumbnails yet (or they failed).
 */
import { and, eq, inArray, isNull, notExists, sql } from "drizzle-orm";
import { splitExtension, type PreviewMeta, type SheetThumbEntry } from "@sitekeep/shared";
import type { Db } from "../db/index.js";
import { drawingSheets, fileVersions, files, versionPreviews } from "../db/schema.js";
import type { JobQueue } from "../jobs/queue.js";
import type { Storage } from "../core/platform/storage.js";
import { renderRegions } from "./ocr.js";
import { caskEngineUrl, caskThumbs, caskThumbsVersion } from "../cask/engine.js";

/** 썸네일을 만드는 판: PDF, 그리고 CASK 엔진이 있으면 DWG·DXF(도곽마다 엔진이 굽는다). */
export function thumbnailable(fileName: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const ext = splitExtension(fileName).extension.toLowerCase();
  return ext === "pdf" || ((ext === "dwg" || ext === "dxf") && !!caskEngineUrl(env));
}

export const SHEET_THUMBS_JOB = "sheet_thumbnails";
/** Image width in pixels: a 220 px card on a 2x screen. */
export const THUMB_WIDTH = 440;
/** At most this many pixels per image (very long, narrow pages). */
const THUMB_MAX_PIXELS = 440 * 1200;
/** Pages rendered per worker run, and the time one run may take. */
const CHUNK = 25;
const CHUNK_TIMEOUT_MS = 300_000;
/** Images embedded in the PDF larger than this are not decoded (as for OCR). */
const MAX_IMAGE_PIXELS = 300_000_000;

/** Queues the thumbnails of a PDF version unless they exist or are on their way. */
export async function queueSheetThumbnails(db: Db, jobs: JobQueue, versionId: string, opts: { force?: boolean } = {}): Promise<boolean> {
  const [row] = await db
    .select({ status: versionPreviews.status })
    .from(versionPreviews)
    .where(and(eq(versionPreviews.versionId, versionId), eq(versionPreviews.kind, "thumbs")));
  if (row && (row.status === "pending" || row.status === "processing")) return false;
  if (row?.status === "ready" && !opts.force) return false;
  const values = { status: "pending" as const, error: null, updatedAt: new Date() };
  await db
    .insert(versionPreviews)
    .values({ versionId, kind: "thumbs", ...values })
    .onConflictDoUpdate({ target: [versionPreviews.versionId, versionPreviews.kind], set: values });
  await jobs.enqueue(SHEET_THUMBS_JOB, { versionId });
  return true;
}

/**
 * Job: renders the sheet pages of one PDF version and stores them. A version without sheets, not a
 * PDF or deleted meanwhile: nothing happens.
 */
export async function buildSheetThumbnails(db: Db, storage: Storage, versionId: string): Promise<number> {
  const [row] = await db
    .select({ v: fileVersions, f: files })
    .from(fileVersions)
    .innerJoin(files, eq(files.id, fileVersions.fileId))
    .where(eq(fileVersions.id, versionId));
  if (!row || row.f.deletedAt || !thumbnailable(row.f.name)) {
    await db.delete(versionPreviews).where(and(eq(versionPreviews.versionId, versionId), eq(versionPreviews.kind, "thumbs")));
    return 0;
  }
  const pages = (await db.select({ page: drawingSheets.page }).from(drawingSheets).where(eq(drawingSheets.versionId, versionId)))
    .map((r) => r.page)
    .sort((x, y) => x - y);
  const [prev] = await db
    .select({ storageKey: versionPreviews.storageKey, attempts: versionPreviews.attempts })
    .from(versionPreviews)
    .where(and(eq(versionPreviews.versionId, versionId), eq(versionPreviews.kind, "thumbs")));
  const set = async (values: { status: "processing" | "ready" | "failed"; storageKey?: string | null; error?: string | null; meta?: PreviewMeta }) => {
    const v = { ...values, updatedAt: new Date() };
    await db
      .insert(versionPreviews)
      .values({ versionId, kind: "thumbs", ...v })
      .onConflictDoUpdate({ target: [versionPreviews.versionId, versionPreviews.kind], set: v });
  };
  if (!pages.length) {
    await db.delete(versionPreviews).where(and(eq(versionPreviews.versionId, versionId), eq(versionPreviews.kind, "thumbs")));
    if (prev?.storageKey) await storage.remove(prev.storageKey).catch(() => undefined);
    return 0;
  }
  await db
    .insert(versionPreviews)
    .values({ versionId, kind: "thumbs", status: "processing", attempts: 1 })
    .onConflictDoUpdate({
      target: [versionPreviews.versionId, versionPreviews.kind],
      set: { status: "processing", error: null, attempts: (prev?.attempts ?? 0) + 1, updatedAt: new Date() },
    });
  try {
    const parts: Uint8Array[] = [];
    const thumbs: SheetThumbEntry[] = [];
    let offset = 0;
    let caskVersion: number | undefined;
    const copy = await storage.acquireLocal(row.v.storageKey);
    try {
      if (splitExtension(row.f.name).extension.toLowerCase() !== "pdf") {
        // CASK: 도곽마다 엔진이 구운 JPEG — 도면 목록에 있는 page 만
        const wanted = new Set(pages);
        const made = await caskThumbs(copy.path, row.f.name);
        caskVersion = made.version;
        for (const t of made.thumbs) {
          if (!wanted.has(t.page)) continue;
          parts.push(t.jpeg);
          thumbs.push({ page: t.page, offset, length: t.jpeg.byteLength });
          offset += t.jpeg.byteLength;
        }
      }
      for (let i = 0; !/^(dwg|dxf)$/i.test(splitExtension(row.f.name).extension) && i < pages.length; i += CHUNK) {
        const regions = await renderRegions(
          {
            filePath: copy.path,
            pages: pages.slice(i, i + CHUNK).map((n) => ({ n, box: { x0: 0, y0: 0, x1: 1, y1: 1 } })),
            dpi: 72,
            width: THUMB_WIDTH,
            maxPixels: THUMB_MAX_PIXELS,
            maxImagePixels: MAX_IMAGE_PIXELS,
            format: "jpeg",
            quality: 78,
          },
          CHUNK_TIMEOUT_MS,
        );
        for (const r of regions) {
          parts.push(r.png);
          thumbs.push({ page: r.n, offset, length: r.png.byteLength });
          offset += r.png.byteLength;
        }
      }
    } finally {
      await copy.release();
    }
    if (!thumbs.length) throw new Error("no page could be rendered");
    const bytes = new Uint8Array(offset);
    let at = 0;
    for (const p of parts) {
      bytes.set(p, at);
      at += p.byteLength;
    }
    const stored = await storage.putBytes(bytes, `projects/${row.f.projectId}/previews`);
    await set({ status: "ready", storageKey: stored.key, error: null, meta: caskVersion ? { thumbs, caskThumbs: caskVersion } : { thumbs } });
    if (prev?.storageKey && prev.storageKey !== stored.key) await storage.remove(prev.storageKey).catch(() => undefined);
    return thumbs.length;
  } catch (err) {
    await set({ status: "failed", error: (err instanceof Error ? err.message : String(err)).slice(0, 1000) });
    throw err;
  }
}

/**
 * Start-up backfill: PDF versions that have sheets but no thumbnails yet (sheets read before the
 * server made thumbnails) are queued once, current versions first. A failed or pending one is not
 * queued again here.
 */
export async function queueSheetThumbnailBackfill(db: Db, jobs: JobQueue, limit = 20_000): Promise<number> {
  const rows = await db
    .selectDistinct({ versionId: drawingSheets.versionId, current: sql<boolean>`${fileVersions.version} = ${files.currentVersion}` })
    .from(drawingSheets)
    .innerJoin(files, eq(files.id, drawingSheets.fileId))
    .innerJoin(fileVersions, eq(fileVersions.id, drawingSheets.versionId))
    .where(
      and(
        isNull(files.deletedAt),
        caskEngineUrl()
          ? sql`(lower(${files.name}) like '%.pdf' or lower(${files.name}) like '%.dwg' or lower(${files.name}) like '%.dxf')`
          : sql`lower(${files.name}) like '%.pdf'`,
        notExists(
          db
            .select({ one: sql`1` })
            .from(versionPreviews)
            .where(and(eq(versionPreviews.versionId, drawingSheets.versionId), eq(versionPreviews.kind, "thumbs"))),
        ),
      ),
    )
    .limit(limit);
  rows.sort((x, y) => Number(y.current) - Number(x.current));
  let queued = 0;
  for (const r of rows) if (await queueSheetThumbnails(db, jobs, r.versionId)) queued++;
  return queued;
}

/**
 * CASK 썸네일 다시 굽기: 엔진의 그리는 방식 판이 바뀌면(THUMBS_VERSION) 판이 다른 DWG·DXF 썸네일을
 * 다시 굽는다 — 설치 스크립트로 엔진만 올려도 옛 그림이 남지 않게. 엔진이 없거나 답이 없으면 하지 않는다.
 */
export async function queueCaskThumbnailRebuild(db: Db, jobs: JobQueue, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const version = await caskThumbsVersion(env);
  if (version === null) return 0;
  const rows = await db
    .select({ versionId: versionPreviews.versionId, meta: versionPreviews.meta })
    .from(versionPreviews)
    .innerJoin(fileVersions, eq(fileVersions.id, versionPreviews.versionId))
    .innerJoin(files, eq(files.id, fileVersions.fileId))
    .where(
      and(
        eq(versionPreviews.kind, "thumbs"),
        eq(versionPreviews.status, "ready"),
        isNull(files.deletedAt),
        sql`(lower(${files.name}) like '%.dwg' or lower(${files.name}) like '%.dxf')`,
      ),
    );
  let queued = 0;
  for (const r of rows) if (r.meta.caskThumbs !== version && (await queueSheetThumbnails(db, jobs, r.versionId, { force: true }))) queued++;
  return queued;
}

/** Byte ranges of the thumbnails of the given versions (ready ones only). */
export async function thumbnailIndex(db: Db, versionIds: string[]): Promise<Map<string, Set<number>>> {
  const out = new Map<string, Set<number>>();
  if (!versionIds.length) return out;
  const unique = [...new Set(versionIds)];
  for (let i = 0; i < unique.length; i += 1000) {
    const rows = await db
      .select({ versionId: versionPreviews.versionId, meta: versionPreviews.meta })
      .from(versionPreviews)
      .where(and(inArray(versionPreviews.versionId, unique.slice(i, i + 1000)), eq(versionPreviews.kind, "thumbs"), eq(versionPreviews.status, "ready")));
    for (const r of rows) out.set(r.versionId, new Set((r.meta.thumbs ?? []).map((t) => t.page)));
  }
  return out;
}

/** The stored object and byte range of one page's thumbnail, or null. */
export async function thumbnailOf(db: Db, versionId: string, page: number): Promise<{ key: string; entry: SheetThumbEntry } | null> {
  const [row] = await db
    .select({ key: versionPreviews.storageKey, meta: versionPreviews.meta })
    .from(versionPreviews)
    .where(and(eq(versionPreviews.versionId, versionId), eq(versionPreviews.kind, "thumbs"), eq(versionPreviews.status, "ready")));
  const entry = row?.meta.thumbs?.find((t) => t.page === page);
  return row?.key && entry ? { key: row.key, entry } : null;
}
