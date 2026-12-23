// CASK 엔진 연결 — 가짜 엔진(HTTP)으로 DWG 변환이 엔진으로 가고 LibreDWG 로 새지 않는지, 도곽마다 한 장이 되는지.
import { createServer, type Server } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Converters } from "../../src/previews/converters.js";
import { caskChanges, caskDxf, changeMarks, caskModel, caskModelFile, caskModelReceipt, caskSheets, caskThumbs, caskThumbsVersion } from "../../src/cask/engine.js";
import { sheetsFromCask } from "../../src/sheets/extract.js";

const SHEETS = {
  schema: "cask.sheets/1",
  file: { name: "가상.dwg", sha256: "x", bytes: 3 },
  sheets: [
    { id: "S1", bbox: [0, 0, 841, 594], number: { text: "A-101" }, title: { text: "1층 평면도" }, drawnTitle: null, floor: null, kind: null, discipline: { text: "건축" }, paper: null },
    { id: "S2", bbox: [900, 0, 1741, 594], number: null, title: { text: "복사 도곽 제목" }, drawnTitle: { text: "2층 평면도" }, floor: null, kind: null, discipline: null, paper: null },
  ],
  warnings: [],
  separation: {
    schema: "cask.separation/1",
    groups: [{ id: "law", label: "법령", count: 1 }],
    texts: [{ handle: "A1", sheetId: "S1", text: "관련 법령", x: 15, y: 30, height: 3, group: "law" }],
  },
};

let server: Server;
let url = "";
const seen: { route: string; name: string; bytes: number }[] = [];
let dir = "";

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      seen.push({ route: req.url ?? "", name: decodeURIComponent(String(req.headers["x-file-name"] ?? "")), bytes: Buffer.concat(chunks).length });
      if (req.url === "/api/dxf") {
        const parts = req.headers["x-cask-parts"];
        if (parts === "body,dimensions") res.setHeader("X-Cask-Parts", parts);
        if (parts === "body,law") res.setHeader("X-Cask-Parts", "body");
        return res.end(parts ? String(parts) : "0\nSECTION\n0\nEOF\n");
      }
      if (req.url === "/api/sheets") return res.end(JSON.stringify(SHEETS));
      if (req.url === "/api/sheetdiff")
        return res.end(
          JSON.stringify({
            schema: "cask.sheetdiff/1",
            pairs: [
              {
                match: "number",
                before: { id: "S1" },
                after: { id: "S2", number: { text: "A-102" }, title: { text: "2층 평면도" } },
                shift: { dx: 10, dy: 0 },
                texts: {
                  added: [{ after: { text: "창고", x: 1, y: 2, handle: "A1" }, before: null }],
                  removed: [{ before: { text: "사무소", x: 5, y: 6, handle: "B1" }, after: null }],
                  changed: [{ before: { text: "사무실", x: 0, y: 0, handle: "C0" }, after: { text: "회의실", x: 3, y: 4, handle: "C1" } }],
                  moved: [],
                },
                inserts: { added: [], removed: [], changed: [], moved: [{ before: { block: "WC", x: 0, y: 0, handle: "D0" }, after: { block: "WC", x: 7, y: 8, handle: "D1" } }] },
                geometry: { added: [{ kind: "line" }], removed: [] },
                clusters: [{ bbox: [0, 0, 4, 5], items: 3, counts: { added: 2, changed: 1 } }],
              },
            ],
            summary: { unitsMatch: true },
            warnings: ["이전 판: 시험 경고"],
            addedSheets: [{ id: "S1", number: { text: "A-101" }, title: null }],
            removedSheets: [{ number: { text: "A-103" }, title: { text: "지붕층" } }],
          }),
        );
      if (req.url === "/api/model") return res.writeHead(202).end(JSON.stringify({ schema: "cask.model-receipt/1", id: String(req.headers["x-cask-drawings"]), status: "building", reason: null, files: [] }));
      if (req.url === "/api/model/k") return res.end(JSON.stringify({ schema: "cask.site/1" }));
      if (req.url === "/api/model/k/bim.html") return res.end("<!doctype html>");
      if (req.url === "/healthz") return res.end(JSON.stringify({ ok: true, thumbsVersion: 3 }));
      if (req.url === "/api/thumbs")
        return res.end(JSON.stringify({ schema: "cask.thumbs/1", version: 3, width: 440, format: "jpeg", thumbs: [{ index: 1, sheet: "S2", jpeg: Buffer.from([0xff, 0xd8, 0xff, 1]).toString("base64") }] }));
      res.statusCode = 422;
      res.end(JSON.stringify({ error: "DWG·DXF 가 아니다" }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const a = server.address();
  url = `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`;
  dir = await mkdtemp(path.join(os.tmpdir(), "cask-engine-"));
  await writeFile(path.join(dir, "in.dwg"), "abc");
});
afterAll(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

describe("CASK 엔진 연결", () => {
  it("선택한 종류만 전송하고 엔진이 선택을 무시하거나 다른 조합을 보내면 거절한다", async () => {
    const read = (parts: string) => caskDxf(path.join(dir, "in.dwg"), "가상.dwg", { CASK_ENGINE_URL: url }, parts);
    expect((await read("body,dimensions")).toString()).toBe("body,dimensions");
    await expect(read("body")).rejects.toThrow("분리하지 못했습니다");
    await expect(read("body,law")).rejects.toThrow("분리하지 못했습니다");
    const before = seen.length;
    for (const bad of ["", "body,", "body,body", "other", "body, law"]) await expect(read(bad)).rejects.toThrow("종류");
    expect(seen).toHaveLength(before);
  });

  it("엔진이 있으면 DWG 변환은 엔진으로 — LibreDWG 를 부르지 않는다", async () => {
    const calls: string[] = [];
    const c = new Converters({
      env: { CASK_ENGINE_URL: url },
      dwg2dxfPath: "/x/dwg2dxf",
      runner: async (cmd) => {
        calls.push(cmd);
        return { code: 0, stdout: "", stderr: "", errorLines: 0, entityErrorLines: 0 };
      },
    });
    const out = path.join(dir, "out.dxf");
    const r = await c.dwgToDxf(path.join(dir, "in.dwg"), out);
    expect(r.converter).toBe("cask");
    expect(calls).toEqual([]);
    expect(await readFile(out, "utf8")).toContain("SECTION");
    expect(seen.at(-1)).toMatchObject({ route: "/api/dxf", bytes: 3 });
  });

  it("현장 묶음 — 바이트 경계와 판만 알리고 이름은 보내지 않는다", async () => {
    vi.stubEnv("CASK_ENGINE_URL", url);
    try {
      const made = await caskModel([{ bytes: Buffer.from("abc"), side: "both" }, { bytes: Buffer.from("de"), side: "old" }]);
      expect([made.id, made.status]).toEqual(['[[3,"both"],[2,"old"]]', "building"]);
      expect(seen.at(-1)).toEqual({ route: "/api/model", name: "", bytes: 5 });
      expect((await caskModelFile("k", "bim.html")).toString()).toBe("<!doctype html>");
      await expect(caskModelReceipt("k")).rejects.toThrow("cask.model-receipt/1");
      await expect(caskModelReceipt("none")).rejects.toThrow("422");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("도곽마다 한 장 — 번호 없는 도곽은 순번, 도면명은 안쪽 제목 먼저", async () => {
    const data = await caskSheets(path.join(dir, "in.dwg"), "가상.dwg", { CASK_ENGINE_URL: url });
    expect(seen.at(-1)).toMatchObject({ route: "/api/sheets", name: "가상.dwg" });
    expect(data.separation).toEqual(SHEETS.separation);
    const rows = sheetsFromCask(data, { fileName: "가상.dwg", documentCode: null, description: null, nameFields: null, attributes: {} });
    expect(rows.map((r) => [r.page, r.pageCount, r.number, r.numberSource, r.title, r.discipline])).toEqual([
      [1, 2, "A-101", "titleblock", "1층 평면도", "건축"],
      [2, 2, "가상-02", "filename", "2층 평면도", null],
    ]);
  });

  it("도곽 썸네일 — 엔진 순번(0부터)을 도면 목록 page(1부터)로", async () => {
    const out = await caskThumbs(path.join(dir, "in.dwg"), "가상.dwg", { CASK_ENGINE_URL: url });
    expect(seen.at(-1)).toMatchObject({ route: "/api/thumbs", name: "가상.dwg" });
    expect(out.version).toBe(3);
    expect(out.thumbs).toHaveLength(1);
    expect(out.thumbs[0]!.page).toBe(2);
    expect([...out.thumbs[0]!.jpeg.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
  });

  it("엔진의 썸네일 판 — 엔진이 없거나 답이 없으면 null", async () => {
    expect(await caskThumbsVersion({ CASK_ENGINE_URL: url })).toBe(3);
    expect(await caskThumbsVersion({})).toBeNull();
    expect(await caskThumbsVersion({ CASK_ENGINE_URL: "http://127.0.0.1:1" })).toBeNull();
  });

  it("판 변경 표시 — 새 판 도곽 page 로, 빠짐은 도곽 이동량을 더한 새 판 좌표로", async () => {
    const f = { path: path.join(dir, "in.dwg"), name: "가상.dwg" };
    const out = await caskChanges(f, f, { CASK_ENGINE_URL: url });
    expect(seen.at(-1)).toMatchObject({ route: "/api/sheetdiff" });
    // 가짜 엔진 SHEETS 는 S1·S2 두 장 — S2 = page 2, 짝 없는 새 도곽 S1 = page 1
    expect(out.sheets.map((s) => [s.page, s.match, s.marks.length])).toEqual([
      [1, "new", 0],
      [2, "number", 4],
    ]);
    const marks = out.sheets[1]!.marks;
    expect(marks.find((m) => m.status === "removed")).toMatchObject({ label: "사무소", x: 15, y: 6 });
    expect(marks.find((m) => m.status === "changed")).toMatchObject({ label: "회의실", before: "사무실", x: 3, y: 4 });
    expect(marks.find((m) => m.status === "moved")).toMatchObject({ kind: "block", label: "WC", x: 7, y: 8 });
    expect(out.removedSheets).toEqual([{ number: "A-103", title: "지붕층" }]);
    expect(out.comparable).toBe(true);
    expect(out.sheets[1]!.shapes).toEqual({ added: 1, removed: 0, moved: 0 });
    // 묶음 안 글자: 창고(1,2)·회의실(3,4) — 사무소(15,6)·WC(7,8) 는 묶음 밖
    expect(out.sheets[1]!.clusters[0]!.marks.map((m) => m.label).sort()).toEqual(["창고", "회의실"]);
    expect(out.warnings).toEqual(["이전 판: 시험 경고"]);
  });

  it("번호 바뀜·축척 다름·도곽 없는 도면 — 도곽마다 표시하고, 도면 전체는 한 장으로", () => {
    const sheets = (ids: string[]) => ({ schema: "cask.sheets/1", file: { sha256: "x" }, sheets: ids.map((id) => ({ id, bbox: [0, 0, 1, 1] })) }) as never;
    const pair = (id: string, match: string, comparable: boolean) => ({
      match,
      comparable,
      before: { id: "B" + id, number: { text: "EE-005" } },
      after: { id, number: { text: "EE-002" } },
      shift: { dx: 0, dy: 0 },
      texts: { added: [{ after: { text: "새 글", x: 1, y: 1, handle: "A" } }] },
      clusters: [{ bbox: [0, 0, 2, 2], items: 1, counts: { added: 1 } }],
    });
    const r = changeMarks({ pairs: [pair("S1", "title+renumbered", true), pair("S2", "number", false)], summary: { unitsMatch: true } }, sheets(["S1", "S2"]));
    expect(r.sheets.map((s) => [s.page, s.renumberedFrom, s.comparable, s.clusters.length])).toEqual([
      [1, "EE-005", true, 1],
      [2, null, false, 0],
    ]);
    // 도곽이 양쪽 다 없는 도면 — 도곽 밖 결과가 page 1
    const whole = changeMarks(
      { pairs: [], summary: { unitsMatch: true }, outside: { extent: 900, texts: { added: [{ after: { text: "철거", x: 5, y: 5, handle: "T" } }] }, clusters: [{ bbox: [4, 4, 6, 6], items: 1, counts: { added: 1 } }] } },
      sheets([]),
    );
    expect(whole.sheets.map((s) => [s.page, s.match, s.extent, s.clusters[0]!.marks[0]!.label])).toEqual([[1, "whole", 900, "철거"]]);
    const redrawn = changeMarks({ pairs: [{ ...pair("S1", "number", true), redrawn: true, clusters: [] }], summary: { unitsMatch: true } }, sheets(["S1"]));
    expect(redrawn.sheets[0]).toMatchObject({ redrawn: true, clusters: [] });
    // 도형이 상한을 넘어 선 비교를 건너뛴 도곽 — 「바뀐 곳 없음」이 아니라 건너뜀으로 전달
    const skipped = changeMarks({ pairs: [{ ...pair("S1", "number", true), clusters: [], geometry: { added: [], removed: [], skipped: true } }], summary: { unitsMatch: true } }, sheets(["S1"]));
    expect(skipped.sheets[0]).toMatchObject({ shapesSkipped: true });
    // 두 판 모두 단위가 없으면 비교는 하되 「단위 미상」을 알린다
    const unknown = changeMarks({ pairs: [{ ...pair("S1", "number", true), clusters: [] }], summary: { unitsMatch: true, units: "unknown" } }, sheets(["S1"]));
    expect(unknown).toMatchObject({ comparable: true, unitsUnknown: true });
  });
});
