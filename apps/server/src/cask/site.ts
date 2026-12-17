/** 한 현장의 CAD 묶음. 요청 시간 제한보다 오래 걸리는 변환을 폴링으로 분리한다. */
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { splitExtension } from "@sitekeep/shared";
import type { ResolvedDeps } from "../app/deps.js";
import { HttpError, badRequest, notFound } from "../core/platform/http.js";
import { loadVersion, requireDownload } from "../modules/documents/files.js";
import { msg } from "../i18n/index.js";
import { caskEngineUrl, caskSite } from "./engine.js";

const MAX_BYTES = 200 * 1024 * 1024;
const MAX_FILES = 100;
const KEEP_MS = 5 * 60_000;
const POLICY = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'";
type User = NonNullable<FastifyRequest["user"]>;
type Params = { pid: string; id: string };
type Review = { pid: string; owner: string; ids: string[]; state: "running" | "ready" | "failed"; html?: Buffer };

export function registerSite(api: FastifyInstance, { db, storage }: Pick<ResolvedDeps, "db" | "storage">) {
  // 엔진 한 번에 한 현장. 결과는 이 프로세스에만 두며 내려주거나 유효 시간이 끝나면 폐기한다.
  const reviews = new Map<string, Review>();
  const missing = () => notFound(msg("previews:errors.notForFile"));
  const invalid = () => badRequest(msg("previews:errors.notForFile"));
  const find = (p: Params, user: User) => {
    const job = reviews.get(p.id);
    if (!job || job.owner !== user.id || job.pid !== p.pid) throw missing();
    return job;
  };
  async function sources(job: Review, user: User) {
    const rows = [];
    let bytes = 0;
    for (const vid of job.ids) {
      const { a, file, version, tree } = await loadVersion(db, job.pid, vid, user);
      requireDownload(tree, a, file);
      const extension = splitExtension(file.name).extension.toLowerCase();
      bytes += Number(version.size);
      if (!["dwg", "dxf"].includes(extension) || !Number.isSafeInteger(bytes) || bytes > MAX_BYTES || !version.size) throw invalid();
      rows.push({ key: version.storageKey, size: Number(version.size), extension });
    }
    return rows;
  }
  async function run(rows: Awaited<ReturnType<typeof sources>>) {
    const files = [];
    for (const row of rows) {
      const bytes = await storage.withLocalCopy(row.key, (p) => readFile(p));
      if (bytes.length !== row.size) throw invalid();
      files.push({ bytes, extension: row.extension });
    }
    return caskSite(files);
  }
  api.post<{ Params: { pid: string }; Body: { versions?: string[] } }>("/projects/:pid/cask/site", async (req, reply) => {
    if (!caskEngineUrl()) throw missing();
    const ids = req.body?.versions;
    if (!Array.isArray(ids) || !ids.length || ids.length > MAX_FILES || new Set(ids).size !== ids.length ||
        !ids.every((v) => typeof v === "string" && v.length === 36)) throw invalid();
    const job: Review = { pid: req.params.pid, ids, owner: req.user!.id, state: "running" };
    const rows = await sources(job, req.user!);
    if (reviews.size >= 4 || [...reviews.values()].some((j) => j.state === "running")) {
      throw new HttpError(409, "cask_busy", "CASK");
    }
    const id = randomUUID();
    reviews.set(id, job);
    void run(rows).then((html) => {
      job.html = html;
      job.state = "ready";
    }, () => {
      job.state = "failed";
    }).finally(() => setTimeout(() => reviews.delete(id), KEEP_MS).unref());
    return reply.code(202).header("Cache-Control", "no-store").send({ id });
  });
  api.get<{ Params: Params }>("/projects/:pid/cask/site/:id", async (req, reply) => {
    const job = find(req.params, req.user!);
    if (job.state === "failed") reviews.delete(req.params.id);
    return reply.header("Cache-Control", "private, no-store").send({ state: job.state });
  });
  api.get<{ Params: Params }>("/projects/:pid/cask/site/:id/view", async (req, reply) => {
    const job = find(req.params, req.user!);
    if (!job.html) throw missing();
    // 복원 중 접근 권한이 바뀌었을 수 있다. 같은 판 전부를 다시 확인한다.
    await sources(job, req.user!);
    reviews.delete(req.params.id);
    return reply.type("text/html; charset=utf-8").header("Cache-Control", "private, no-store")
      .header("Content-Security-Policy", POLICY).send(job.html);
  });
}
