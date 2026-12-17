/**
 * In-browser viewers: preview status and derivatives of a version.
 *   GET  /projects/:pid/versions/:vid/preview          viewer kind + derivative statuses (queues missing ones)
 *   GET  /projects/:pid/versions/:vid/preview/:kind    the derivative (pdf | sheet JSON | dxf | text);
 *   POST /projects/:pid/versions/:vid/preview/:kind    build on demand / retry
 *   GET  /projects/:pid/versions/:vid/pdf              PDF for the PDF viewer: the file itself or its office PDF
 *   GET  /projects/:pid/versions/:vid/media            inline content with Range (images, video, audio, text, DXF, office)
 *   GET  /admin/converters                             office → PDF converter and LibreDWG status (administrators)
 * All need view permission on the file only (like /content); nothing here is a download.
 */
import type { FastifyInstance, FastifyReply } from "fastify";
import { and, desc, eq, lt } from "drizzle-orm";
import {
  DXF_NORMALIZE_VERSION,
  PREVIEW_KINDS,
  isCaskSelection,
  can,
  splitExtension,
  viewerFor,
  type PreviewDto,
  type PreviewKind,
  type PreviewMeta,
  type ConvertersStatusDto,
  type VersionPreviewDto,
} from "@sitekeep/shared";
import type { ResolvedDeps } from "../app/deps.js";
import { fileVersions, versionPreviews, versionTexts } from "../db/schema.js";
import { HttpError, badRequest, conflict, forbidden, notFound } from "../core/platform/http.js";
import { officePdfAvailable, previewsOf, queuePreview, registerPreviewJobs, sceneWanted } from "../previews/service.js";
import { registerSearchOcrJobs } from "./search-ocr.js";
import { canDownloadFile, loadVersion, requireView } from "../modules/documents/files.js";
import { logClassAccess, requireClassAllows, watermarkText } from "../core/security/security-classes.js";
import { watermarkPdf } from "./watermark.js";
import { clientInfo, recordView } from "../cde/events.js";
import { msg, requestLanguage } from "../i18n/index.js";
import { registerSite } from "../cask/site.js";
import { CaskEngineError, caskChanges, caskCompareDxf, caskDxf, caskEngineUrl, caskSheets } from "../cask/engine.js";

const MEDIA_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  avif: "image/avif",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  ogv: "video/ogg",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  flac: "audio/flac",
};
/** Viewers whose original file is served by /media (text kinds as text/plain; office files are rendered in the browser). */
const MEDIA_VIEWERS = new Set(["image", "video", "audio", "text", "markdown", "email", "cad", "sheet", "document", "slides"]);

const SANDBOX = "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; media-src 'self'";

function inlineHeaders(reply: FastifyReply, name: string, type: string) {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "");
  reply.header("Content-Disposition", `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  reply.header("Content-Type", type);
  reply.header("X-Content-Type-Options", "nosniff");
  reply.header("Content-Security-Policy", SANDBOX);
  reply.header("Cache-Control", "private, max-age=3600");
}

/** Storage keys stay on the server. */
function publicMeta(meta: PreviewMeta): PreviewMeta {
  const { thumbs: _thumbs, ...rest } = meta;
  return rest;
}

/** Sheet thumbnails ("thumbs") are stored with the previews but served by the sheets API. */
function isViewerPreview<T extends { kind: string }>(r: T): r is T & { kind: PreviewKind } {
  return (PREVIEW_KINDS as readonly string[]).includes(r.kind);
}

function parseKind(raw: string): PreviewKind {
  if (!(PREVIEW_KINDS as readonly string[]).includes(raw)) throw notFound(msg("previews:entities.preview"));
  return raw as PreviewKind;
}

export async function previewRoutes(api: FastifyInstance, deps: ResolvedDeps) {
  registerSite(api, deps);
  const { db, storage, jobs, converters, office } = deps;
  registerPreviewJobs(jobs, { db, storage, converters, office, log: (m, e) => api.log.warn({ e }, m) });
  // OCR of scanned PDFs for search (#191 B8), bulk lane.
  registerSearchOcrJobs(jobs, { db, storage, log: (m, e) => api.log.warn({ e }, m) });

  async function dto(pid: string, vid: string, user: NonNullable<import("fastify").FastifyRequest["user"]>, lang: string): Promise<VersionPreviewDto> {
    const { a, file, version, tree } = await loadVersion(db, pid, vid, user);
    requireView(tree, a, file);
    const spec = viewerFor(file.name, lang);
    let rows = await previewsOf(db, version.id);
    // Versions uploaded before the viewers (or whose job was lost) are queued when first opened.
    const missing = spec.previews.filter((k) => !rows.some((r) => r.kind === k));
    const dxf = rows.find((r) => r.kind === "dxf");
    // DXF previews made before the viewer rewrite (leaders, wipeouts, layouts; #216) are made again.
    // Only drawings that show something.
    if (dxf?.status === "ready" && dxf.meta.cad && sceneWanted(dxf.meta) && dxf.meta.cad.normalize?.version !== DXF_NORMALIZE_VERSION && !missing.includes("dxf")) missing.push("dxf");
    if (missing.length) {
      for (const k of missing) await queuePreview(db, jobs, version.id, k);
      rows = await previewsOf(db, version.id);
    }
    const perm = tree.permission(a.principal, file.folderId);
    const previews: PreviewDto[] = rows.filter(isViewerPreview).map((r) => ({
      kind: r.kind,
      status: r.status,
      error: r.status === "unavailable" ? null : r.error,
      hint: r.status === "unavailable" ? r.error : null,
      meta: publicMeta(r.meta),
      updatedAt: r.updatedAt.toISOString(),
    }));
    const requestable = [...spec.previews, ...spec.onDemand];
    return {
      versionId: version.id,
      fileId: file.id,
      folderId: file.folderId,
      fileName: file.name,
      extension: splitExtension(file.name).extension.toLowerCase(),
      version: version.version,
      currentVersion: file.currentVersion,
      size: version.size,
      uploadedAt: version.uploadedAt.toISOString(),
      viewer: spec.kind,
      viewerLabel: spec.label,
      previews,
      canRequest: requestable.filter((k) => {
        const s = previews.find((p) => p.kind === k)?.status;
        return !s || s === "failed" || s === "unavailable";
      }),
      canDownload: canDownloadFile(tree, a, file),
      pdfConverter: await officePdfAvailable(office),
      caskEngine: !!caskEngineUrl(),
      // ISO 19650-5 (#279): the class and the line the viewer lays over the content.
      ...tree.fileClassFields(file),
      watermark: watermarkText(tree, a, file),
    };
  }

  api.get<{ Params: { pid: string; vid: string } }>("/projects/:pid/versions/:vid/preview", async (req) => {
    const out = await dto(req.params.pid, req.params.vid, req.user!, requestLanguage(req));
    await recordView(db, {
      projectId: req.params.pid,
      userId: req.user!.id,
      fileId: out.fileId,
      versionId: out.versionId,
      kind: "preview",
      client: clientInfo(req),
    });
    const { a, file, tree } = await loadVersion(db, req.params.pid, req.params.vid, req.user!);
    await logClassAccess(db, tree, a, file, "preview", { versionId: out.versionId });
    return out;
  });

  api.post<{ Params: { pid: string; vid: string; kind: string } }>("/projects/:pid/versions/:vid/preview/:kind", async (req) => {
    const kind = parseKind(req.params.kind);
    const { a, file, version, tree } = await loadVersion(db, req.params.pid, req.params.vid, req.user!);
    requireView(tree, a, file);
    const spec = viewerFor(file.name);
    if (![...spec.previews, ...spec.onDemand].includes(kind)) throw badRequest(msg("previews:errors.notForFile"));
    const [row] = await db
      .select({ status: versionPreviews.status })
      .from(versionPreviews)
      .where(and(eq(versionPreviews.versionId, version.id), eq(versionPreviews.kind, kind)));
    if (!row || row.status === "failed" || row.status === "unavailable") await queuePreview(db, jobs, version.id, kind);
    return dto(req.params.pid, req.params.vid, req.user!, requestLanguage(req));
  });

  api.get<{ Params: { pid: string; vid: string; kind: string }; Querystring: { space?: string } }>("/projects/:pid/versions/:vid/preview/:kind", async (req, reply) => {
    const kind = parseKind(req.params.kind);
    const { a, file, version, tree } = await loadVersion(db, req.params.pid, req.params.vid, req.user!);
    requireView(tree, a, file);
    // Content of a class closed to outside connections is not served to API / OAuth tokens (#279).
    requireClassAllows(tree, a, file, "restrictDownload");
    await logClassAccess(db, tree, a, file, "content", { versionId: version.id, preview: kind });
    const [row] = await db
      .select()
      .from(versionPreviews)
      .where(and(eq(versionPreviews.versionId, version.id), eq(versionPreviews.kind, kind)));
    if (!row || row.status !== "ready") throw conflict(msg("previews:errors.notReady", { status: row?.status ?? msg("previews:status.none") }));
    const base = splitExtension(file.name).base;
    if (kind === "text") {
      const [t] = await db.select().from(versionTexts).where(eq(versionTexts.versionId, version.id));
      inlineHeaders(reply, `${base}.txt`, "text/plain; charset=utf-8");
      return reply.send(t?.content ?? "");
    }
    if (kind === "dxf" && row.meta.original) {
      inlineHeaders(reply, file.name, "application/octet-stream");
      reply.header("Content-Length", String(version.size));
      return reply.send(storage.get(version.storageKey));
    }
    if (!row.storageKey) throw conflict(msg("previews:errors.noFile"));
    if (kind === "pdf") inlineHeaders(reply, `${base}.pdf`, "application/pdf");
    else if (kind === "sheet") {
      inlineHeaders(reply, `${base}.json`, "application/json; charset=utf-8");
      reply.header("Content-Encoding", "gzip");
    } else inlineHeaders(reply, `${base}.dxf`, "application/octet-stream");
    reply.header("Content-Length", String(await storage.size(row.storageKey)));
    return reply.send(storage.get(row.storageKey));
  });

  /**
   * CASK: 이 판의 도곽(cask.sheets/1 — 도곽마다 범위·도면번호·도면명·층·공종과 근거 handle).
   * 뷰어가 도곽 하나만 확대해 열 때 쓴다. 보기 권한만 필요(미리보기와 같다). 엔진이 없으면 404.
   */
  api.get<{ Params: { pid: string; vid: string } }>("/projects/:pid/versions/:vid/cask/sheets", async (req, reply) => {
    const { a, file, version, tree } = await loadVersion(db, req.params.pid, req.params.vid, req.user!);
    requireView(tree, a, file);
    requireClassAllows(tree, a, file, "restrictDownload");
    if (!caskEngineUrl()) throw notFound(msg("previews:errors.notForFile"));
    const ext = splitExtension(file.name).extension.toLowerCase();
    if (ext !== "dwg" && ext !== "dxf") throw badRequest(msg("previews:errors.notForFile"));
    let out;
    try {
      out = await storage.withLocalCopy(version.storageKey, (p) => caskSheets(p, file.name));
    } catch (err) {
      if (err instanceof CaskEngineError) throw new HttpError(502, "cask_engine", err.message);
      throw err;
    }
    reply.header("Cache-Control", "private, max-age=3600");
    return out;
  });

  /**
   * CASK: 이 판이 직전 판에서 바뀐 곳 — 도곽마다 글자·블록의 더해짐·빠짐·바뀜·옮김과 새 판 좌표.
   * 직전 판 = 같은 파일의 바로 아래 판 번호. 첫 판이면 base null. 보기 권한·내려받기 제한은 미리보기와 같다.
   */
  api.get<{ Params: { pid: string; vid: string } }>("/projects/:pid/versions/:vid/cask/changes", async (req, reply) => {
    const { a, file, version, tree } = await loadVersion(db, req.params.pid, req.params.vid, req.user!);
    requireView(tree, a, file);
    requireClassAllows(tree, a, file, "restrictDownload");
    if (!caskEngineUrl()) throw notFound(msg("previews:errors.notForFile"));
    const ext = splitExtension(file.name).extension.toLowerCase();
    if (ext !== "dwg" && ext !== "dxf") throw badRequest(msg("previews:errors.notForFile"));
    const [prev] = await db
      .select()
      .from(fileVersions)
      .where(and(eq(fileVersions.fileId, file.id), lt(fileVersions.version, version.version)))
      .orderBy(desc(fileVersions.version))
      .limit(1);
    // 판이 더해지면 같은 주소의 답이 바뀌고(직전 판이 달라진다) 응답 꼴도 자라므로 브라우저에 두지 않는다 — 비교 결과는 엔진이 보관한다
    reply.header("Cache-Control", "no-store");
    const note = "글자·블록과 선·호·원을 비교합니다. 해치·치수는 비교하지 않습니다.";
    if (!prev) return { base: null, sheets: [], removedSheets: [], comparable: true, warnings: [], note };
    try {
      const body = await storage.withLocalCopy(prev.storageKey, (before) =>
        storage.withLocalCopy(version.storageKey, (after) => caskChanges({ path: before, name: file.name }, { path: after, name: file.name })),
      );
      return { base: { versionId: prev.id, version: prev.version }, ...body, note };
    } catch (err) {
      if (err instanceof CaskEngineError) throw new HttpError(502, "cask_engine", err.message);
      throw err;
    }
  });

  /** CASK: 직전 판과의 비교 도면(DXF) — 그대로 회색·바뀐 것만 색. 직전 판이 없으면 404. */
  api.get<{ Params: { pid: string; vid: string } }>("/projects/:pid/versions/:vid/cask/changes/dxf", async (req, reply) => {
    const { a, file, version, tree } = await loadVersion(db, req.params.pid, req.params.vid, req.user!);
    requireView(tree, a, file);
    requireClassAllows(tree, a, file, "restrictDownload");
    if (!caskEngineUrl()) throw notFound(msg("previews:errors.notForFile"));
    const ext = splitExtension(file.name).extension.toLowerCase();
    if (ext !== "dwg" && ext !== "dxf") throw badRequest(msg("previews:errors.notForFile"));
    const [prev] = await db
      .select()
      .from(fileVersions)
      .where(and(eq(fileVersions.fileId, file.id), lt(fileVersions.version, version.version)))
      .orderBy(desc(fileVersions.version))
      .limit(1);
    if (!prev) throw notFound(msg("previews:errors.notForFile"));
    await logClassAccess(db, tree, a, file, "content", { versionId: version.id, preview: "dxf" });
    let out: Buffer;
    try {
      out = await storage.withLocalCopy(prev.storageKey, (before) =>
        storage.withLocalCopy(version.storageKey, (after) => caskCompareDxf({ path: before, name: file.name }, { path: after, name: file.name })),
      );
    } catch (err) {
      if (err instanceof CaskEngineError) throw new HttpError(502, "cask_engine", err.message);
      throw err;
    }
    reply.header("Cache-Control", "no-store");
    reply.type("application/dxf");
    return reply.send(out);
  });

  /** CASK: 이 판의 표준 DXF(R2018, ACadSharp) — MLightCAD 뷰어가 읽는다. 보기 권한만(미리보기와 같다). */
  api.get<{ Params: { pid: string; vid: string }; Querystring: { parts?: string } }>("/projects/:pid/versions/:vid/cask/dxf", async (req, reply) => {
    const { a, file, version, tree } = await loadVersion(db, req.params.pid, req.params.vid, req.user!);
    requireView(tree, a, file);
    requireClassAllows(tree, a, file, "restrictDownload");
    if (!caskEngineUrl()) throw notFound(msg("previews:errors.notForFile"));
    const ext = splitExtension(file.name).extension.toLowerCase();
    if (ext !== "dwg" && ext !== "dxf") throw badRequest(msg("previews:errors.notForFile"));
    const { parts } = req.query;
    if (parts !== undefined && !isCaskSelection(parts)) throw badRequest(msg("previews:errors.notForFile"));
    await logClassAccess(db, tree, a, file, "content", { versionId: version.id, preview: "dxf" });
    let out: Buffer;
    try {
      out = await storage.withLocalCopy(version.storageKey, (p) => caskDxf(p, file.name, process.env, parts));
    } catch (err) {
      if (err instanceof CaskEngineError) throw new HttpError(502, "cask_engine", err.message);
      throw err;
    }
    inlineHeaders(reply, `${splitExtension(file.name).base}.dxf`, "application/dxf");
    if (parts !== undefined) reply.header("X-Cask-Parts", parts);
    reply.header("Cache-Control", "private, max-age=3600");
    reply.header("Content-Length", String(out.length));
    return reply.send(out);
  });

  /** PDF for the PDF viewer (markups work on office files through their PDF). */
  api.get<{ Params: { pid: string; vid: string } }>("/projects/:pid/versions/:vid/pdf", async (req, reply) => {
    const { a, file, version, tree } = await loadVersion(db, req.params.pid, req.params.vid, req.user!);
    requireView(tree, a, file);
    requireClassAllows(tree, a, file, "restrictDownload");
    await recordView(db, { projectId: a.project.id, userId: a.user.id, fileId: file.id, versionId: version.id, kind: "pdf", client: clientInfo(req) });
    await logClassAccess(db, tree, a, file, "pdf", { versionId: version.id });
    const ext = splitExtension(file.name).extension.toLowerCase();
    // ISO 19650-5 (#279): the PDF of a watermarked class carries the class, the person and the time.
    const mark = watermarkText(tree, a, file);
    if (mark) {
      let key: string | null = ext === "pdf" ? version.storageKey : null;
      if (!key) {
        const [pdf] = await db
          .select()
          .from(versionPreviews)
          .where(and(eq(versionPreviews.versionId, version.id), eq(versionPreviews.kind, "pdf")));
        if (!pdf) throw notFound(msg("previews:entities.pdfPreview"));
        if (pdf.status !== "ready" || !pdf.storageKey) throw conflict(msg("previews:errors.pdfNotReady", { status: pdf.status }));
        key = pdf.storageKey;
      }
      // Fail closed: no unstamped PDF for a class that asks for a watermark.
      const stamped = await watermarkPdf(storage.get(key), mark).catch((err: unknown) => {
        req.log.warn({ err, fileId: file.id }, "watermark failed");
        throw new HttpError(422, "watermark_failed", msg("documents:securityClass.watermarkFailed"));
      });
      inlineHeaders(reply, ext === "pdf" ? file.name : `${splitExtension(file.name).base}.pdf`, "application/pdf");
      reply.header("Cache-Control", "private, no-store");
      reply.header("Content-Length", String(stamped.byteLength));
      return reply.send(Buffer.from(stamped));
    }
    if (ext === "pdf") {
      inlineHeaders(reply, file.name, "application/pdf");
      reply.header("Content-Length", String(version.size));
      return reply.send(storage.get(version.storageKey));
    }
    const [row] = await db
      .select()
      .from(versionPreviews)
      .where(and(eq(versionPreviews.versionId, version.id), eq(versionPreviews.kind, "pdf")));
    if (!row) throw notFound(msg("previews:entities.pdfPreview"));
    if (row.status !== "ready" || !row.storageKey) throw conflict(msg("previews:errors.pdfNotReady", { status: row.status }));
    inlineHeaders(reply, `${splitExtension(file.name).base}.pdf`, "application/pdf");
    reply.header("Content-Length", String(await storage.size(row.storageKey)));
    return reply.send(storage.get(row.storageKey));
  });

  /** Original content for the simple viewers, with byte ranges (video seeking). */
  api.get<{ Params: { pid: string; vid: string } }>("/projects/:pid/versions/:vid/media", async (req, reply) => {
    const { a, file, version, tree } = await loadVersion(db, req.params.pid, req.params.vid, req.user!);
    requireView(tree, a, file);
    const ext = splitExtension(file.name).extension.toLowerCase();
    const spec = viewerFor(file.name);
    if (!MEDIA_VIEWERS.has(spec.kind)) throw new HttpError(415, "unsupported", msg("previews:errors.unsupportedType"));
    requireClassAllows(tree, a, file, "restrictDownload");
    await recordView(db, { projectId: a.project.id, userId: a.user.id, fileId: file.id, versionId: version.id, kind: "media", client: clientInfo(req) });
    // Byte-range requests of one playback are logged once (the first range).
    if (!req.headers.range || /^bytes=0-/.test(req.headers.range)) await logClassAccess(db, tree, a, file, "media", { versionId: version.id });
    const binary = spec.kind === "cad" || spec.kind === "sheet" || spec.kind === "document" || spec.kind === "slides";
    const type = MEDIA_TYPES[ext] ?? (binary ? "application/octet-stream" : "text/plain; charset=utf-8");
    inlineHeaders(reply, file.name, type);
    reply.header("Accept-Ranges", "bytes");
    const size = version.size;
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
    if (range && (range[1] || range[2])) {
      let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      let end = range[1] && range[2] ? Number(range[2]) : size - 1;
      end = Math.min(end, size - 1);
      if (start > end || start >= size) {
        reply.header("Content-Range", `bytes */${size}`);
        return reply.status(416).send();
      }
      start = Math.max(0, start);
      reply.status(206);
      reply.header("Content-Range", `bytes ${start}-${end}/${size}`);
      reply.header("Content-Length", String(end - start + 1));
      return reply.send(storage.get(version.storageKey, { start, end }));
    }
    reply.header("Content-Length", String(size));
    return reply.send(storage.get(version.storageKey));
  });

  api.get("/admin/converters", async (req): Promise<ConvertersStatusDto> => {
    if (!req.user?.isAdmin) throw forbidden(msg("previews:errors.adminOnly"));
    return { ...converters.status(), office: (await office.status(requestLanguage(req))).converter };
  });
}
