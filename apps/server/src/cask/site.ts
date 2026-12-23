/**
 * 한 현장의 CAD 묶음 → 3D BIM 과 적산. 고른 판과 그 직전 판을 엔진에 보내고, 엔진이 만든 화면과 적산서를 전한다.
 * 결과는 엔진이 도면 내용으로 보관한다. 여기에는 누가 어떤 판으로 열었는지만 두고, 내줄 때마다 권한을 다시 본다.
 */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { and, desc, eq, lt } from "drizzle-orm";
import { splitExtension } from "@sitekeep/shared";
import type { ResolvedDeps } from "../app/deps.js";
import { HttpError, badRequest, notFound } from "../core/platform/http.js";
import { fileVersions } from "../db/schema.js";
import { loadVersion, requireDownload } from "../modules/documents/files.js";
import { msg } from "../i18n/index.js";
import { CaskEngineError, caskEngineUrl, caskModel, caskModelFile, caskModelReceipt, type CaskSide } from "./engine.js";

const MAX_BYTES = 200 * 1024 * 1024;
const MAX_FILES = 100;
const KEEP_MS = 12 * 60 * 60_000;
const POLICY = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'";
/** 화면은 열어 보이고 적산서는 내려받는다. */
const FILES: Record<string, { type: string; download?: string }> = {
  "bim.html": { type: "text/html; charset=utf-8" },
  "takeoff.html": { type: "text/html; charset=utf-8" },
  "takeoff.xlsx": { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", download: "적산서.xlsx" },
};
type User = NonNullable<FastifyRequest["user"]>;
type Params = { pid: string; id: string };
type Review = { pid: string; owner: string; ids: string[]; model: string; at: number };
type Row = { key: string; size: number; side: CaskSide };

/** 엔진의 오류 문구에는 도면 글자가 없다(엔진 규칙). */
async function engine<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    if (err instanceof CaskEngineError) throw new HttpError(502, "cask_engine", err.message);
    throw err;
  }
}

export function registerSite(api: FastifyInstance, { db, storage }: Pick<ResolvedDeps, "db" | "storage">) {
  const reviews = new Map<string, Review>();
  const missing = () => notFound(msg("previews:errors.notForFile"));
  const invalid = () => badRequest(msg("previews:errors.notForFile"));
  const find = (p: Params, user: User) => {
    const job = reviews.get(p.id);
    if (!job || job.owner !== user.id || job.pid !== p.pid) throw missing();
    return job;
  };
  const total = (rows: Row[]) => rows.reduce((sum, r) => sum + r.size, 0);

  /** 고른 판마다 권한과 형식을 확인하고, 직전 판이 있으면 함께 싣는다. 직전 판은 같은 파일이라 권한이 같다. */
  async function sources(pid: string, ids: string[], user: User): Promise<Row[]> {
    const rows: Row[] = [];
    for (const vid of ids) {
      const { a, file, version, tree } = await loadVersion(db, pid, vid, user);
      requireDownload(tree, a, file);
      const size = Number(version.size);
      if (!["dwg", "dxf"].includes(splitExtension(file.name).extension.toLowerCase()) || !Number.isSafeInteger(size) || size <= 0) throw invalid();
      const [past] = await db
        .select()
        .from(fileVersions)
        .where(and(eq(fileVersions.fileId, file.id), lt(fileVersions.version, version.version)))
        .orderBy(desc(fileVersions.version))
        .limit(1);
      const before = Number(past?.size);
      rows.push({ key: version.storageKey, size, side: before > 0 ? "new" : "both" });
      if (before > 0) rows.push({ key: past!.storageKey, size: before, side: "old" });
    }
    const now = rows.filter((r) => r.side !== "old");
    if (total(now) > MAX_BYTES) throw invalid();
    // 고친 도면이 없거나 두 판을 함께 보낼 수 없으면 견주지 않는다
    return now.length === rows.length || total(rows) > MAX_BYTES ? now.map((r) => ({ ...r, side: "new" as const })) : rows;
  }

  api.post<{ Params: { pid: string }; Body: { versions?: string[] } }>("/projects/:pid/cask/site", async (req, reply) => {
    if (!caskEngineUrl()) throw missing();
    const ids = req.body?.versions;
    if (!Array.isArray(ids) || !ids.length || ids.length > MAX_FILES || new Set(ids).size !== ids.length ||
        !ids.every((v) => typeof v === "string" && v.length === 36)) throw invalid();
    const files = [];
    for (const row of await sources(req.params.pid, ids, req.user!)) {
      const bytes = await storage.withLocalCopy(row.key, (p) => readFile(p));
      if (bytes.length !== row.size) throw invalid();
      files.push({ bytes, side: row.side });
    }
    const { id: model } = await engine(caskModel(files));
    const id = randomUUID();
    for (const [key, job] of reviews) if (Date.now() - job.at > KEEP_MS) reviews.delete(key);
    reviews.set(id, { pid: req.params.pid, owner: req.user!.id, ids, model, at: Date.now() });
    return reply.code(202).header("Cache-Control", "no-store").send({ id });
  });

  api.get<{ Params: Params }>("/projects/:pid/cask/site/:id", async (req, reply) => {
    const { status, reason, files, takeoff, change } = await engine(caskModelReceipt(find(req.params, req.user!).model));
    return reply.header("Cache-Control", "private, no-store").send({
      state: status, reason, files: files.filter((name) => name in FILES), takeoff: takeoff?.reason ?? null, changes: change?.counts ?? null,
    });
  });

  api.get<{ Params: Params & { name: string } }>("/projects/:pid/cask/site/:id/:name", async (req, reply) => {
    const job = find(req.params, req.user!);
    const file = Object.hasOwn(FILES, req.params.name) ? FILES[req.params.name]! : null;
    if (!file) throw missing();
    // 세우는 동안 접근 권한이 바뀌었을 수 있다. 같은 판 전부를 다시 확인한다.
    await sources(job.pid, job.ids, req.user!);
    const body = await engine(caskModelFile(job.model, req.params.name));
    reply.type(file.type).header("Cache-Control", "private, no-store");
    if (file.download) reply.header("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(file.download)}`);
    else reply.header("Content-Security-Policy", POLICY);
    return reply.send(body);
  });
}
