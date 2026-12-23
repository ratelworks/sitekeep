/**
 * CASK 엔진 연결 — 같은 맥에서 도는 CASK(`python -m cask serve`)에 도면 바이트를 보내 결과를 받는다.
 * 계약은 HTTP·JSON 뿐(코드를 가져오지 않는다). CASK_ENGINE_URL 이 없으면 쓰지 않는다.
 *   POST {url}/api/dxf     도면 바이트 → 표준 DXF. 선택 시 요청·응답에 같은 X-Cask-Parts가 필요하다.
 *   POST {url}/api/sheets  도면 바이트 → cask.sheets/1(도곽마다 범위·도면번호·도면명·층·공종, 선택적 cask.separation/1)
 * 엔진은 원본 sha256 으로 결과를 보관하므로 같은 판을 다시 보내도 한 번만 변환한다.
 */
import { isCaskSelection, type CaskSeparation } from "@sitekeep/shared";
import { outboundFetch } from "../privacy/outbound.js";
import { registerPrivacyConnection } from "../privacy/connections.js";
import { readFile } from "node:fs/promises";
import path from "node:path";

/** 엔진 응답을 기다리는 상한 — 큰 DWG 첫 변환이 1분을 넘을 수 있다. */
const CASK_TIMEOUT_MS = 300_000;

// 개인정보 센터 목록 — 도면 바이트가 이 맥 안의 CASK 엔진으로 간다(바깥 호스트 아님)
registerPrivacyConnection({
  id: "cask:engine",
  name: "CASK 도면 엔진",
  description: "DWG·DXF 도면을 같은 맥의 CASK 엔진으로 보내 표준 DXF 와 도곽 목록을 받습니다",
  hosts: ["127.0.0.1"],
});

export interface CaskSheetValue {
  text: string;
  handle?: string | null;
  rule?: string;
}

export interface CaskSheet {
  id: string;
  bbox: [number, number, number, number];
  number: CaskSheetValue | null;
  title: CaskSheetValue | null;
  drawnTitle: CaskSheetValue | null;
  floor: (CaskSheetValue & { level: number | null }) | null;
  kind: CaskSheetValue | null;
  discipline: CaskSheetValue | null;
  paper: { name: string; scale: number } | null;
}

export interface CaskSheets {
  schema: "cask.sheets/1";
  file: { name: string; sha256: string; bytes: number };
  sheets: CaskSheet[];
  separation?: CaskSeparation;
  warnings: unknown[];
}

export class CaskEngineError extends Error {}

export function caskEngineUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const v = env.CASK_ENGINE_URL?.trim();
  return v ? v.replace(/\/+$/, "") : null;
}

async function post(route: "/api/dxf" | "/api/sheets" | "/api/thumbs", filePath: string, fileName: string, env: NodeJS.ProcessEnv, parts?: string): Promise<Buffer> {
  const base = caskEngineUrl(env);
  if (!base) throw new CaskEngineError("CASK_ENGINE_URL 이 없다");
  if (parts !== undefined && !isCaskSelection(parts)) throw new CaskEngineError("선택한 도면 정보 종류를 확인하세요");
  const body = await readFile(filePath);
  // 바깥 호출 등록부를 거친다(기록·차단 스위치) — 같은 맥 127.0.0.1 이라 LAN 으로 분류된다
  const res = await outboundFetch("cask:engine", base + route, {
    method: "POST",
    body,
    // 머리에는 라틴 글자만 — 이름은 퍼센트 인코딩
    headers: {
      "Content-Type": "application/octet-stream",
      "X-File-Name": encodeURIComponent(path.basename(fileName)),
      ...(parts !== undefined && { "X-Cask-Parts": parts }),
    },
    signal: AbortSignal.timeout(CASK_TIMEOUT_MS),
  }, { connection: "cask:engine" });
  const out = Buffer.from(await res.arrayBuffer());
  if (!res.ok) {
    // 엔진 오류 문구에는 도면 글자가 없다(엔진 규칙) — 상태와 함께 그대로 올린다
    let detail = "";
    try {
      detail = (JSON.parse(out.toString("utf8")) as { error?: string }).error ?? "";
    } catch {
      /* JSON 아님 */
    }
    throw new CaskEngineError(`CASK 엔진 ${res.status}${detail ? `: ${detail}` : ""}`);
  }
  // 이전 엔진이 선택을 무시하면 원본을 분리 결과로 내보내지 않는다.
  if (parts !== undefined && res.headers.get("X-Cask-Parts") !== parts) {
    throw new CaskEngineError("선택한 도면 정보를 분리하지 못했습니다");
  }
  return out;
}

/** DWG·DXF → 표준 DXF 바이트. */
export function caskDxf(filePath: string, fileName: string, env: NodeJS.ProcessEnv = process.env, parts?: string): Promise<Buffer> {
  return post("/api/dxf", filePath, fileName, env, parts);
}

/** DWG·DXF → cask.sheets/1. */
/** cask.thumbs/1 — 도곽마다 JPEG(가로 440). index 는 cask.sheets/1 의 순번(0부터). */
export interface CaskThumbs {
  schema: "cask.thumbs/1";
  /** 그리는 방식 판(엔진 THUMBS_VERSION) */
  version: number;
  width: number;
  format: "jpeg";
  thumbs: { index: number; sheet: string | null; jpeg: string }[];
}

/** 도면 → 도곽 썸네일(엔진이 원본 sha 로 보관해 한 번만 굽는다). */
export async function caskThumbs(filePath: string, fileName: string, env: NodeJS.ProcessEnv = process.env): Promise<{ version: number; thumbs: { page: number; jpeg: Buffer }[] }> {
  const data = JSON.parse((await post("/api/thumbs", filePath, fileName, env)).toString("utf8")) as CaskThumbs;
  if (data.schema !== "cask.thumbs/1" || !Array.isArray(data.thumbs)) throw new CaskEngineError("CASK 엔진 응답이 cask.thumbs/1 이 아니다");
  // 도면 목록의 page 는 도곽 순번 + 1(sheets/extract.ts sheetsFromCask)
  return { version: Number(data.version) || 0, thumbs: data.thumbs.map((t) => ({ page: t.index + 1, jpeg: Buffer.from(t.jpeg, "base64") })) };
}

/** 엔진의 지금 썸네일 판(GET /healthz thumbsVersion). 엔진이 없거나 응답이 없으면 null. */
export async function caskThumbsVersion(env: NodeJS.ProcessEnv = process.env): Promise<number | null> {
  const base = caskEngineUrl(env);
  if (!base) return null;
  try {
    const res = await outboundFetch("cask:engine", `${base}/healthz`, { signal: AbortSignal.timeout(10_000) }, { connection: "cask:engine" });
    if (!res.ok) return null;
    const v = Number(((await res.json()) as { thumbsVersion?: unknown }).thumbsVersion);
    return Number.isFinite(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}

export async function caskSheets(filePath: string, fileName: string, env: NodeJS.ProcessEnv = process.env): Promise<CaskSheets> {
  const data = JSON.parse((await post("/api/sheets", filePath, fileName, env)).toString("utf8")) as CaskSheets;
  if (data.schema !== "cask.sheets/1" || !Array.isArray(data.sheets)) throw new CaskEngineError("CASK 엔진 응답이 cask.sheets/1 이 아니다");
  return data;
}

/** 화면에 칠할 변경 하나 — 좌표는 새 판(after) 표준 DXF 의 모형 공간 좌표. */
export interface CaskChangeMark {
  status: "added" | "removed" | "changed" | "moved";
  kind: "text" | "block";
  x: number;
  y: number;
  /** 바뀐 글자·블록 이름(새 판 기준, 빠짐이면 옛 판) */
  label: string;
  /** 바뀌기 전 글자·블록 이름(changed 일 때) */
  before?: string;
  handle: string;
}

/** 검토 묶음 — 가까운 변경(글자·블록·선)을 한데 모은 자리(새 판 좌표). 이전·다음으로 이 단위로 옮겨 다닌다. */
export interface CaskChangeCluster {
  bbox: [number, number, number, number];
  items: number;
  counts: Partial<Record<CaskChangeMark["status"] | "other", number>>;
  /** 묶음 안 글자·블록 변경(바뀐 글자는 「전 → 후」로 보여 준다) */
  marks: CaskChangeMark[];
}

/** 새 판 도곽마다 변경(page = 새 판 도곽 순번 + 1). 짝 없는 새 도곽은 added, 옛 도곽은 removedSheets. */
export interface CaskChanges {
  base: { versionId: string; version: number };
  sheets: {
    page: number;
    number: string | null;
    title: string | null;
    match: string | "new";
    marks: CaskChangeMark[];
    clusters: CaskChangeCluster[];
    /** 선·호 변경 개수 */
    shapes: { added: number; removed: number; moved: number };
    /** 거짓이면 이 도곽은 내용을 비교하지 않았다(두 판의 축척이 다름) */
    comparable: boolean;
    /** 도면번호만 바뀐 같은 도면이면 이전 판 번호 */
    renumberedFrom: string | null;
    /** 선이 거의 다 달라 새로 그린 도면으로 본 도곽 — 하나하나 표시하지 않는다 */
    redrawn: boolean;
    /** 도형이 너무 많아 선·호 비교를 하지 않았다 — 「바뀐 곳 없음」으로 말하지 않는다 */
    shapesSkipped: boolean;
    /** 도곽 없는 도면 전체 한 장일 때 도면 범위의 긴 변(확대 여백 계산용) */
    extent?: number;
  }[];
  removedSheets: { number: string | null; title: string | null }[];
  /** 두 판의 도면 단위가 같아 좌표 비교가 뜻을 갖는가 — 거짓이면 marks 를 비운다 */
  comparable: boolean;
  /** 두 판 모두 도면 단위가 적혀 있지 않다 — 모양 변경은 보이되 길이·수량은 확정하지 않는다 */
  unitsUnknown: boolean;
  /** 엔진 경고(도곽을 못 짝지음·단위 다름 등) */
  warnings: string[];
  /** 비교하지 못한 까닭(직원에게 보이는 말) — 비교했으면 없다 */
  reason?: string;
  note: string;
}

interface DiffItem {
  status?: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
}

/** 두 보관본 sha → cask.sheetdiff/1(엔진 /api/sheetdiff). */
async function sheetdiff(before: string, after: string, env: NodeJS.ProcessEnv): Promise<Record<string, unknown>> {
  const base = caskEngineUrl(env);
  if (!base) throw new CaskEngineError("CASK_ENGINE_URL 이 없다");
  const res = await outboundFetch("cask:engine", base + "/api/sheetdiff", {
    method: "POST",
    body: JSON.stringify({ before, after }),
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(CASK_TIMEOUT_MS),
  }, { connection: "cask:engine" });
  const out = Buffer.from(await res.arrayBuffer());
  if (!res.ok) {
    let reason = String(res.status);
    try {
      reason = String((JSON.parse(out.toString("utf8")) as { error?: unknown }).error ?? reason);
    } catch {
      /* 본문이 JSON 이 아니면 상태만 */
    }
    throw new CaskEngineError(`CASK 엔진 ${reason}`);
  }
  const data = JSON.parse(out.toString("utf8")) as Record<string, unknown>;
  if (data.schema !== "cask.sheetdiff/1") throw new CaskEngineError("CASK 엔진 응답이 cask.sheetdiff/1 이 아니다");
  return data;
}

type Cluster = { bbox: [number, number, number, number]; items: number; counts: Record<string, number> };

/** 한 묶음(도곽 짝 또는 도곽 없는 도면 전체)의 글자·블록 변경 → 표시. 빠짐은 옛 자리에 이동량을 더해 새 판 좌표로. */
function groupMarks(p: Record<string, unknown>, shift: { dx: number; dy: number }): CaskChangeMark[] {
  const marks: CaskChangeMark[] = [];
  for (const [group, kind] of [["texts", "text"], ["inserts", "block"]] as const) {
    const g = (p[group] as Record<string, DiffItem[]>) ?? {};
    for (const status of ["added", "removed", "changed", "moved"] as const) {
      for (const it of g[status] ?? []) {
        const at = status === "removed" ? it.before : it.after;
        if (!at) continue;
        const name = (o: Record<string, unknown> | null | undefined) => String((kind === "text" ? o?.text : o?.block) ?? "");
        marks.push({
          status,
          kind,
          x: Number(at.x) + (status === "removed" ? shift.dx : 0),
          y: Number(at.y) + (status === "removed" ? shift.dy : 0),
          label: name(at),
          ...(status === "changed" ? { before: name(it.before) } : {}),
          handle: String(at.handle ?? ""),
        });
      }
    }
  }
  return marks;
}

function groupClusters(p: Record<string, unknown>, marks: CaskChangeMark[]): CaskChangeCluster[] {
  return ((p.clusters as Cluster[]) ?? []).map((c) => {
    const [x0, y0, x1, y1] = c.bbox;
    return { ...c, marks: marks.filter((m) => m.x >= x0 && m.x <= x1 && m.y >= y0 && m.y <= y1) };
  });
}

function shapesSkipped(p: Record<string, unknown>): boolean {
  return (p.geometry as { skipped?: boolean } | undefined)?.skipped === true;
}

function shapeCount(p: Record<string, unknown>) {
  const geo = (p.geometry as { added?: unknown[]; removed?: unknown[]; moved?: unknown[] } | undefined) ?? {};
  return { added: geo.added?.length ?? 0, removed: geo.removed?.length ?? 0, moved: geo.moved?.length ?? 0 };
}

/** cask.sheetdiff/1 → 화면에 칠할 표시. 도곽이 양쪽 다 없는 도면은 도면 전체를 한 장(page 1)으로 낸다. */
export function changeMarks(diff: Record<string, unknown>, afterSheets: CaskSheets): Omit<CaskChanges, "base" | "note"> {
  const index = new Map(afterSheets.sheets.map((s, i) => [s.id, i]));
  const pairs = (diff.pairs as Record<string, unknown>[]) ?? [];
  const sheets: CaskChanges["sheets"] = [];
  for (const p of pairs) {
    const after = p.after as { id: string; number?: { text: string } | null; title?: { text: string } | null };
    const before = p.before as { number?: { text: string } | null };
    const i = index.get(after.id);
    if (i === undefined) continue;
    const comparable = p.comparable !== false;
    const marks = comparable ? groupMarks(p, (p.shift as { dx: number; dy: number }) ?? { dx: 0, dy: 0 }) : [];
    sheets.push({
      page: i + 1,
      number: after.number?.text ?? null,
      title: after.title?.text ?? null,
      match: String(p.match ?? ""),
      marks,
      clusters: comparable ? groupClusters(p, marks) : [],
      shapes: shapeCount(p),
      comparable,
      renumberedFrom: String(p.match ?? "").endsWith("+renumbered") ? (before.number?.text ?? null) : null,
      redrawn: p.redrawn === true,
      shapesSkipped: comparable && shapesSkipped(p),
    });
  }
  for (const s of (diff.addedSheets as { id: string; number?: { text: string } | null; title?: { text: string } | null }[]) ?? []) {
    const i = index.get(s.id);
    if (i !== undefined)
      sheets.push({
        page: i + 1,
        number: s.number?.text ?? null,
        title: s.title?.text ?? null,
        match: "new",
        marks: [],
        clusters: [],
        shapes: { added: 0, removed: 0, moved: 0 },
        comparable: true,
        renumberedFrom: null,
        redrawn: false,
        shapesSkipped: false,
      });
  }
  const outside = diff.outside as Record<string, unknown> | undefined;
  if (afterSheets.sheets.length === 0 && outside && !pairs.length) {
    // 도곽 없는 도면(철거 현황도·하천 구조도 등) — 도면 전체가 한 장
    const marks = groupMarks(outside, { dx: 0, dy: 0 });
    sheets.push({
      page: 1,
      number: null,
      title: null,
      match: "whole",
      marks,
      clusters: groupClusters(outside, marks),
      shapes: shapeCount(outside),
      comparable: true,
      renumberedFrom: null,
      redrawn: outside.redrawn === true,
      shapesSkipped: shapesSkipped(outside),
      ...(typeof outside.extent === "number" ? { extent: outside.extent } : {}),
    });
  }
  sheets.sort((a, b) => a.page - b.page);
  const comparable = (diff.summary as { unitsMatch?: boolean } | undefined)?.unitsMatch !== false;
  // 단위가 다르면 좌표를 직접 비교한 결과라 표시를 믿을 수 없다 — 도곽 짝만 두고 표시는 뺀다
  if (!comparable) for (const s of sheets) {
    s.marks = [];
    s.clusters = [];
  }
  const warnings = ((diff.warnings as unknown[]) ?? []).map(String);
  const removedSheets = ((diff.removedSheets as { number?: { text: string } | null; title?: { text: string } | null }[]) ?? []).map((s) => ({
    number: s.number?.text ?? null,
    title: s.title?.text ?? null,
  }));
  const unitsUnknown = (diff.summary as { units?: string } | undefined)?.units === "unknown";
  return { sheets, removedSheets, comparable, unitsUnknown, warnings };
}

/** 두 판 파일 → 새 판 도곽마다 변경 표시. 두 판 모두 엔진에 보관되게 먼저 sheets 를 부른다(보관본이면 바로 돌아온다). */
export async function caskChanges(
  before: { path: string; name: string },
  after: { path: string; name: string },
  env: NodeJS.ProcessEnv = process.env,
): Promise<Omit<CaskChanges, "base" | "note">> {
  // 이전 판을 엔진이 읽지 못하면(잘린 DWG 등) 오류가 아니라 「비교할 수 없음」— 지금 판 보기는 그대로 된다
  let a: CaskSheets;
  try {
    a = await caskSheets(before.path, before.name, env);
  } catch (err) {
    if (!(err instanceof CaskEngineError)) throw err;
    return { sheets: [], removedSheets: [], comparable: false, unitsUnknown: false, warnings: [err.message], reason: "previousUnreadable" };
  }
  const b = await caskSheets(after.path, after.name, env);
  const d = await sheetdiff(String(a.file.sha256), String(b.file.sha256), env);
  return changeMarks(d, b);
}

/** 두 판 파일 → 칠한 비교 DXF(그대로 회색·바뀐 것만 색·빠진 것은 옛 판에서 빨강, 엔진 /api/compare-dxf). */
export async function caskCompareDxf(
  before: { path: string; name: string },
  after: { path: string; name: string },
  env: NodeJS.ProcessEnv = process.env,
): Promise<Buffer> {
  const a = await caskSheets(before.path, before.name, env);
  const b = await caskSheets(after.path, after.name, env);
  const base = caskEngineUrl(env);
  if (!base) throw new CaskEngineError("CASK_ENGINE_URL 이 없다");
  const res = await outboundFetch("cask:engine", base + "/api/compare-dxf", {
    method: "POST",
    body: JSON.stringify({ before: a.file.sha256, after: b.file.sha256 }),
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(CASK_TIMEOUT_MS),
  }, { connection: "cask:engine" });
  const out = Buffer.from(await res.arrayBuffer());
  if (!res.ok) throw new CaskEngineError(`CASK 엔진 ${res.status}`);
  return out;
}


/** 새 판에만 · 이전 판에만 · 두 판에 모두 든 도면. */
export type CaskSide = "new" | "old" | "both";

/** cask.model-receipt/1 — 도면 묶음 하나로 세운 3D BIM 과 적산. id 는 도면 내용으로 정해지므로 같은 묶음이면 같다. */
export interface CaskModelReceipt {
  schema: "cask.model-receipt/1";
  id: string;
  status: "building" | "ready" | "failed";
  /** 세우지 못한 까닭: unread(읽은 도면 없음) · noPlan(층 평면 없음) · 그 밖의 탈 */
  reason: string | null;
  files: string[];
  /** 적산하지 못했으면 reason 에 까닭(noFrame = 층별 구조평면 없음, noHeight = 구조평면의 층 높이를 못 읽음) */
  takeoff?: { reason: string | null };
  /** 이전 판을 함께 보냈을 때만 */
  change?: { counts: Record<string, number> } | null;
}

async function model(route: string, init: RequestInit = {}): Promise<Response> {
  const base = caskEngineUrl();
  if (!base) throw new CaskEngineError("CASK_ENGINE_URL 이 없다");
  const res = await outboundFetch("cask:engine", `${base}/api/model${route}`, { ...init, signal: AbortSignal.timeout(CASK_TIMEOUT_MS) }, { connection: "cask:engine" });
  if (!res.ok) {
    await res.body?.cancel();
    throw new CaskEngineError(`CASK 엔진 ${res.status}`);
  }
  return res;
}

async function receipt(res: Response): Promise<CaskModelReceipt> {
  const data = (await res.json()) as CaskModelReceipt;
  if (data.schema !== "cask.model-receipt/1" || !Array.isArray(data.files)) throw new CaskEngineError("CASK 엔진 응답이 cask.model-receipt/1 이 아니다");
  return data;
}

/** 한 현장의 도면들 → 3D BIM 과 적산의 영수증. 파일 이름·저장소 주소는 보내지 않는다. 바이트 경계와 판만 전한다. */
export async function caskModel(files: { bytes: Buffer; side: CaskSide }[]): Promise<CaskModelReceipt> {
  return receipt(await model("", {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream", "X-Cask-Drawings": JSON.stringify(files.map((f) => [f.bytes.length, f.side])) },
    body: Buffer.concat(files.map((f) => f.bytes)),
  }));
}

export async function caskModelReceipt(id: string): Promise<CaskModelReceipt> {
  return receipt(await model(`/${id}`));
}

/** 결과 파일 하나(bim.html · takeoff.html · takeoff.xlsx). */
export async function caskModelFile(id: string, name: string): Promise<Buffer> {
  return Buffer.from(await (await model(`/${id}/${name}`)).arrayBuffer());
}
