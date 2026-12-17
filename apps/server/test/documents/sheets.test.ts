/**
 * Drawing sheets and sheet sets (FP-2, docs/features/SHEETS.md): extraction from multi-page PDFs,
 * numbering, set snapshots, permissions and exports.
 */
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import {
  compareSheetNumbers,
  disciplineFrom,
  isSheetFile,
  normalizeTitleBlockTemplate,
  numberSheets,
  pageOrientation,
  sheetKey,
  templateRegion,
  type TitleBlockTemplate,
} from "@sitekeep/shared";
import { buildApp } from "../../src/app/build-app.js";
import { hashPassword } from "../../src/core/security/auth.js";
import { openDb, type DbHandle } from "../../src/db/index.js";
import { auditLog, projectRoles, users, versionPreviews } from "../../src/db/schema.js";
import { SHEET_THUMBS_JOB, queueSheetThumbnailBackfill } from "../../src/sheets/thumbnails.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { LocalStorage } from "../../src/core/platform/storage.js";
import { extractPdfText } from "../../src/docintel/extract.js";
import { readZip } from "../../src/core/formats/zip.js";
import { sheetFromCad, sheetsFromPdf } from "../../src/sheets/extract.js";
import { applyTitleBlock, cleanFieldValue } from "../../src/sheets/titleblock.js";
import { fixOcrCode, ocrDisabledByEnv, wordsToItems } from "../../src/sheets/ocr.js";
import type { WorkerPage } from "../../src/docintel/pdf-worker.js";

// ---------------------------------------------------------------------------
// Fixtures: A3 sheets with a title block bottom-right (pdf-lib Helvetica: WinAnsi letters only)
// ---------------------------------------------------------------------------

interface PageSpec {
  no?: string;
  title?: string;
  rev?: string;
  discipline?: string;
}

async function drawingSet(pages: PageSpec[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const p of pages) {
    const page = doc.addPage([1190, 842]);
    const put = (text: string, x: number, y: number, size = 8) => page.drawText(text, { x, y, size, font });
    put(p.title ?? "KAPAK", 80, 780, 18);
    if (!p.no) continue; // a cover page without a title block
    put("DISIPLIN", 860, 230, 6);
    put(p.discipline ?? "MIMARI", 860, 218, 9);
    put("PAFTA ADI", 860, 196, 6);
    put(p.title ?? "PLAN", 860, 184, 10);
    put(`PAFTA NO: ${p.no}`, 1040, 140, 7);
    put("OLCEK", 860, 100, 6);
    put("1/50", 905, 100, 9);
    put("REV", 1000, 100, 6);
    put(p.rev ?? "P01", 1000, 88, 10);
    put("TARIH", 1060, 60, 6);
    put("15.03.2026", 1060, 48, 9);
  }
  return Buffer.from(await doc.save());
}

type Put = (text: string, x: number, y: number, size?: number) => void;

/**
 * A title block the automatic reader does not know ("DWG REF", "CONTENT", "ISSUE"), and a decoy
 * sheet number at the top left that it would take instead.
 */
function customBlock(put: Put, p: { no: string; title: string; rev: string }): void {
  put("PAFTA NO: WRONG-1", 80, 700, 9);
  put("DWG REF", 870, 200, 6);
  put(p.no, 870, 186, 10);
  put("ISSUE", 1060, 200, 6);
  put(p.rev, 1060, 186, 10);
  put("CONTENT", 870, 150, 6);
  put(p.title, 870, 136, 10);
}

async function customSheet(p: { no: string; title: string; rev: string }): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([1190, 842]);
  customBlock((text, x, y, size = 8) => page.drawText(text, { x, y, size, font }), p);
  return Buffer.from(await doc.save());
}

/** The template for customBlock: the bottom-right block, the number and revision by label, the title by its cell. */
const CUSTOM_TEMPLATE: TitleBlockTemplate = {
  landscape: {
    box: { x0: 0.7, y0: 0.66, x1: 1, y1: 1 },
    fields: [
      { key: "number", label: "DWG REF" },
      { key: "title", box: { x0: 0.7227, y0: 0.8242, x1: 0.9916, y1: 0.85 } },
      { key: "revision", label: "Issue" },
    ],
  },
  portrait: null,
};

const FONT = path.resolve(__dirname, "../../assets/fonts/LiberationSans-Regular.ttf");

/**
 * A scanned sheet: the title block drawn into an image (150 dpi) and the image put on an A3 page,
 * so the PDF has no text layer. Small: the page is mostly white.
 */
async function scannedSheet(draw: (put: Put) => void): Promise<Buffer> {
  GlobalFonts.registerFromPath(FONT, "SheetScan");
  const scale = 150 / 72;
  const canvas = createCanvas(Math.round(1190 * scale), Math.round(842 * scale));
  const g = canvas.getContext("2d");
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.fillStyle = "#000000";
  draw((text, x, y, size = 8) => {
    g.font = `${size * scale}px SheetScan`;
    g.fillText(text, x * scale, (842 - y) * scale);
  });
  const doc = await PDFDocument.create();
  const image = await doc.embedPng(canvas.toBuffer("image/png"));
  doc.addPage([1190, 842]).drawImage(image, { x: 0, y: 0, width: 1190, height: 842 });
  return Buffer.from(await doc.save());
}

/** The title block of drawingSet() on a scan. */
function scannedBlock(put: Put, p: { no: string; title: string; rev: string }): void {
  put("DISIPLIN", 860, 230, 6);
  put("MIMARI", 860, 218, 9);
  put("PAFTA ADI", 860, 196, 6);
  put(p.title, 860, 184, 10);
  put(`PAFTA NO: ${p.no}`, 1040, 140, 7);
  put("REV", 1000, 100, 6);
  put(p.rev, 1000, 88, 10);
  put("TARIH", 1060, 60, 6);
  put("15.03.2026", 1060, 48, 9);
}

const SET_V1: PageSpec[] = [
  { title: "KAPAK" },
  { no: "A-101", title: "ZEMIN KAT PLANI", rev: "P01", discipline: "MIMARI" },
  { no: "A-102", title: "BIRINCI KAT PLANI", rev: "P01", discipline: "MIMARI" },
  { no: "S-201", title: "TEMEL PLANI", rev: "P02", discipline: "STATIK" },
];

// ---------------------------------------------------------------------------
// Pure rules
// ---------------------------------------------------------------------------

describe("sheet numbering (FP-2)", () => {
  it("keeps title-block numbers and numbers the other pages after the code or name", () => {
    const r = numberSheets(
      [
        { page: 1, titleBlockNumber: null },
        { page: 2, titleBlockNumber: "A-101" },
        { page: 3, titleBlockNumber: " A-101 " },
      ],
      "Mimari Set.pdf",
      null,
    );
    expect(r).toEqual([
      { page: 1, number: "Mimari Set-01", source: "filename" },
      { page: 2, number: "A-101", source: "titleblock" },
      { page: 3, number: "A-101 (2)", source: "titleblock" },
    ]);
    expect(numberSheets([{ page: 1, titleBlockNumber: null }], "x.dwg", "PRJ-ORG-ZZ-00-DR-A-0001")).toEqual([
      { page: 1, number: "PRJ-ORG-ZZ-00-DR-A-0001", source: "code" },
    ]);
  });

  it("keys, sorts and recognises drawing files", () => {
    expect(sheetKey(" a-101 ")).toBe("A-101");
    expect(sheetKey("i-1")).toBe(sheetKey("I-1"));
    expect(["A-1001", "A-102", "A-101"].sort(compareSheetNumbers)).toEqual(["A-101", "A-102", "A-1001"]);
    expect(isSheetFile("plan.PDF") && isSheetFile("plan.dwg") && isSheetFile("plan.dxf")).toBe(true);
    expect(isSheetFile("model.ifc")).toBe(false);
    expect(disciplineFrom({ Proje: "ZAVM", Rol: "A" })).toBe("A");
    expect(disciplineFrom({ "Bölüm": "Mekanik" })).toBe("Mekanik");
    expect(disciplineFrom({ Numara: "1" })).toBeNull();
  });
});

describe("sheet extraction from a multi-page PDF (FP-2)", () => {
  it("splits pages into sheets with number, title, discipline, revision and date", async () => {
    const out = await extractPdfText({ data: new Uint8Array(await drawingSet(SET_V1)) }, { maxPages: 50 });
    const sheets = sheetsFromPdf(out, { fileName: "ZAVM-SET.pdf", documentCode: null, description: null, nameFields: null, attributes: {} });
    expect(sheets).toHaveLength(4);
    expect(sheets.map((s) => s.number)).toEqual(["ZAVM-SET-01", "A-101", "A-102", "S-201"]);
    expect(sheets[0]).toMatchObject({ numberSource: "filename", title: null, revision: null });
    expect(sheets[1]).toMatchObject({ page: 2, pageCount: 4, numberSource: "titleblock", revision: "P01", discipline: "MIMARI", date: "2026-03-15" });
    expect(sheets[1]!.title).toContain("ZEMIN KAT PLANI");
    expect(sheets[3]).toMatchObject({ number: "S-201", revision: "P02", discipline: "STATIK" });
  });

  it("makes one sheet of a single-page PDF without a title block and of a DWG", async () => {
    const out = await extractPdfText({ data: new Uint8Array(await drawingSet([{ title: "SKETCH" }])) }, { maxPages: 50 });
    const ctx = { fileName: "Kroki.pdf", documentCode: "ZAVM-PAS-A-0007", description: "Site sketch", nameFields: { Rol: "A" }, attributes: {} };
    expect(sheetsFromPdf(out, ctx)).toEqual([
      {
        page: 1,
        pageCount: 1,
        number: "ZAVM-PAS-A-0007",
        shortNumber: null,
        numberSource: "code",
        title: "Site sketch",
        discipline: "A",
        revision: null,
        date: null,
        readBy: "text",
        ocrConfidence: null,
        fromTemplate: false,
      },
    ]);
    expect(sheetFromCad({ ...ctx, fileName: "plan.dwg", documentCode: null })).toMatchObject({ number: "plan", numberSource: "filename", discipline: "A" });
  });
});

describe("title-block template: region mapping", () => {
  const ctx = { fileName: "Custom.pdf", documentCode: null, description: null, nameFields: null, attributes: {} };

  it("normalises templates and picks the region of the page's orientation", () => {
    const t = normalizeTitleBlockTemplate({
      landscape: {
        box: { x0: 1.2, y0: 0.9, x1: 0.6, y1: 0.5 },
        fields: [
          { key: "number", label: "  Sheet   No " },
          { key: "number", label: "Drawing No" },
          { key: "title", box: { x0: 0.7, y0: 0.7, x1: 0.7, y1: 0.8 } },
          { key: "revision", box: { x0: 0.9, y0: 0.9, x1: 0.95, y1: 0.95 }, label: "" },
          { key: "nope" as never, label: "X" },
        ],
      },
      portrait: { box: { x0: 0.1, y0: 0.1, x1: 0.1, y1: 0.1 }, fields: [] },
    });
    expect(t).toEqual({
      landscape: {
        box: { x0: 0.6, y0: 0.5, x1: 1, y1: 0.9 },
        fields: [
          { key: "number", box: null, label: "Sheet No" },
          { key: "revision", box: { x0: 0.9, y0: 0.9, x1: 0.95, y1: 0.95 }, label: null },
        ],
      },
      portrait: null,
      sample: null,
    });
    expect(normalizeTitleBlockTemplate({ landscape: null, portrait: null })).toBeNull();
    expect(pageOrientation(1190, 842)).toBe("landscape");
    expect(pageOrientation(595, 842)).toBe("portrait");
    expect(templateRegion(t, 1190, 842)?.box.x0).toBe(0.6);
    expect(templateRegion(t, 595, 842)).toBeNull();
  });

  it("reads fields from sub-regions and label keywords on positioned text", () => {
    const item = (s: string, x: number, y: number, h = 8) => ({ s, x, y, w: s.length * h * 0.55, h, hz: true });
    const page: WorkerPage = {
      n: 1,
      width: 1000,
      height: 1000,
      items: [
        item("DRG", 720, 800, 6),
        item("E-410", 720, 815, 10),
        item("Sheet Title: Panel schedule", 720, 860),
        item("REV C03", 900, 900),
        item("OUTSIDE 9", 100, 100),
      ],
    };
    const values = applyTitleBlock(page, {
      box: { x0: 0.7, y0: 0.75, x1: 1, y1: 1 },
      fields: [
        { key: "number", label: "drg" },
        { key: "title", label: "SHEET TITLE" },
        { key: "revision", box: { x0: 0.89, y0: 0.88, x1: 1, y1: 0.91 } },
        { key: "discipline", label: "Discipline" },
        { key: "date", label: "OUTSIDE" },
      ],
    });
    // The label outside the rectangle and the missing one give nothing: automatic reading takes over.
    expect(values).toEqual({ number: "E-410", title: "Panel schedule", revision: "C03" });
    expect(cleanFieldValue("revision", "p2 for approval")).toBe("P02");
    expect(cleanFieldValue("date", "15/03/2026")).toBe("2026-03-15");
    expect(cleanFieldValue("date", "soon")).toBeNull();
  });

  it("reads the template first and the automatic title-block reader as fallback", async () => {
    const custom = await extractPdfText({ data: new Uint8Array(await customSheet({ no: "M-501", title: "BOILER ROOM", rev: "C02" })) });
    // Without a template the automatic reader takes the decoy number and finds no title.
    expect(sheetsFromPdf(custom, ctx)[0]).toMatchObject({ number: "WRONG-1", title: null, fromTemplate: false });
    expect(sheetsFromPdf(custom, ctx, { template: CUSTOM_TEMPLATE })[0]).toMatchObject({
      number: "M-501",
      numberSource: "titleblock",
      title: "BOILER ROOM",
      revision: "C02",
      readBy: "text",
      fromTemplate: true,
    });
    // A template for the other orientation does not apply.
    expect(sheetsFromPdf(custom, ctx, { template: { landscape: null, portrait: CUSTOM_TEMPLATE.landscape } })[0]!.number).toBe("WRONG-1");

    // Only the number mapped: the rest comes from the automatic reader inside the rectangle.
    const standard = await extractPdfText({ data: new Uint8Array(await drawingSet([{ no: "A-101", title: "ZEMIN KAT PLANI", rev: "P01" }])) });
    const numberOnly: TitleBlockTemplate = { landscape: { box: { x0: 0.7, y0: 0.6, x1: 1, y1: 1 }, fields: [{ key: "number", label: "Pafta No" }] }, portrait: null };
    expect(sheetsFromPdf(standard, ctx, { template: numberOnly })[0]).toMatchObject({
      number: "A-101",
      title: "ZEMIN KAT PLANI",
      revision: "P01",
      discipline: "MIMARI",
      date: "2026-03-15",
      fromTemplate: true,
    });
  });

  it("turns OCR words into text items in page points", () => {
    const r = wordsToItems({ scale: 300 / 72, x0: 595, y0: 421 }, [
      {
        baseline: { x0: 100, y0: 200, x1: 500, y1: 200 },
        words: [
          { text: "PAFTA", confidence: 90, bbox: { x0: 100, y0: 172, x1: 200, y1: 200 } },
          { text: "NO:", confidence: 80, bbox: { x0: 210, y0: 172, x1: 260, y1: 200 } },
          { text: " ", confidence: 10, bbox: { x0: 270, y0: 172, x1: 280, y1: 200 } },
        ],
      },
    ]);
    expect(r.items).toHaveLength(2);
    expect(r.items[0]).toEqual({ s: "PAFTA", x: 619, y: 469, w: 24, h: 9.6, hz: true });
    expect(r.confidence).toBe(0.86);
    expect(["PO3", "A-1O1", "1OO", "ROOM", "CO", "l2"].map(fixOcrCode)).toEqual(["P03", "A-101", "100", "ROOM", "CO", "12"]);
    expect(ocrDisabledByEnv("off") && ocrDisabledByEnv("0") && !ocrDisabledByEnv(undefined) && !ocrDisabledByEnv("on")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

let handle: DbHandle;
let app: FastifyInstance;
let jobs: JobQueue;
let dataDir: string;
const PW = "Sifre-1234567";

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(os.tmpdir(), "7dcde-sheets-"));
  handle = await openDb("memory://");
  const storage = new LocalStorage(path.join(dataDir, "storage"));
  jobs = new JobQueue(handle.db, storage);
  app = await buildApp({ db: handle.db, storage, jobs });
  await handle.db.insert(users).values({ email: "admin@7d.test", name: "Admin", passwordHash: await hashPassword(PW), isAdmin: true });
});

afterAll(async () => {
  await app.close();
  await handle.close();
  rmSync(dataDir, { recursive: true, force: true });
});

async function login(email: string): Promise<string> {
  const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password: PW } });
  expect(res.statusCode, res.body).toBe(200);
  return `cde_session=${res.cookies.find((c) => c.name === "cde_session")!.value}`;
}

function api(cookie: string) {
  const call = async (method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.inject({ method: method as "GET", url: `/api/v1${url}`, headers: { cookie, ...headers }, payload: payload as object });
    let body: any = null;
    try {
      body = res.body ? res.json() : null;
    } catch {
      body = res.body;
    }
    return { status: res.statusCode, body, raw: res };
  };
  return {
    get: (u: string, headers?: Record<string, string>) => call("GET", u, undefined, headers),
    post: (u: string, p?: unknown) => call("POST", u, p ?? {}),
    put: (u: string, p: unknown) => call("PUT", u, p),
    patch: (u: string, p: unknown) => call("PATCH", u, p),
    del: (u: string) => call("DELETE", u),
    upload: async (url: string, name: string, data: Buffer) => {
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(data)]), name);
      const req = new Request("http://x", { method: "POST", body: form });
      const res = await app.inject({
        method: "POST",
        url: `/api/v1${url}`,
        headers: { cookie, "content-type": req.headers.get("content-type")! },
        payload: Buffer.from(await req.arrayBuffer()),
      });
      return { status: res.statusCode, body: res.json() };
    },
  };
}
type Api = ReturnType<typeof api>;

describe("sheets API (FP-2)", () => {
  let admin: Api;
  let member: Api;
  let memberId: string;
  let pid: string;
  let shared: string;
  let secret: string;
  let wip: string;
  let rootId: string;
  let setId: string;
  let firstIssueVersion: string;

  it("extracts sheets of PDFs uploaded into Shared folders, not WIP", async () => {
    admin = api(await login("admin@7d.test"));
    memberId = (await admin.post("/users", { email: "uye@7d.test", name: "Üye", password: PW })).body.id;
    member = api(await login("uye@7d.test"));
    const p = await admin.post("/projects", { code: "SHT", name: "Sheets", template: "empty" });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    pid = p.body.id;
    rootId = p.body.rootFolderId;
    expect((await admin.post(`/projects/${pid}/members`, { email: "uye@7d.test" })).status).toBe(200);
    const folder = async (name: string, state: string) => {
      const id = (await admin.post(`/projects/${pid}/folders`, { parentId: p.body.rootFolderId, name })).body.id;
      expect((await admin.patch(`/projects/${pid}/folders/${id}`, { state })).status).toBe(200);
      return id as string;
    };
    shared = await folder("Shared", "shared");
    secret = await folder("Gizli", "shared");
    wip = await folder("WIP", "wip");
    await admin.put(`/projects/${pid}/folders/${shared}/permissions`, { entries: [{ subjectType: "user", subjectId: memberId, level: "view_download" }] });

    expect((await admin.upload(`/projects/${pid}/folders/${shared}/files`, "Mimari Set.pdf", await drawingSet(SET_V1))).status).toBe(200);
    expect((await admin.upload(`/projects/${pid}/folders/${secret}/files`, "Gizli.pdf", await drawingSet([{ no: "X-900", title: "GIZLI" }]))).status).toBe(200);
    expect((await admin.upload(`/projects/${pid}/folders/${wip}/files`, "Taslak.pdf", await drawingSet([{ no: "W-1", title: "TASLAK" }]))).status).toBe(200);
    await jobs.drain();

    const list = await admin.get(`/projects/${pid}/sheets`);
    expect(list.status).toBe(200);
    expect(list.body.sheets.map((s: any) => s.number)).toEqual(["A-101", "A-102", "Mimari Set-01", "S-201", "X-900"]);
    expect(list.body.disciplines).toEqual(["MIMARI", "STATIK"]);
    const a101 = list.body.sheets[0];
    expect(a101).toMatchObject({ page: 2, pageCount: 4, revision: "P01", state: "shared", current: true, format: "pdf", folderPath: expect.stringContaining("Shared") });

    // Filters.
    expect((await admin.get(`/projects/${pid}/sheets?discipline=STATIK`)).body.sheets.map((s: any) => s.number)).toEqual(["S-201"]);
    expect((await admin.get(`/projects/${pid}/sheets?q=birinci`)).body.sheets.map((s: any) => s.number)).toEqual(["A-102"]);
    expect((await admin.get(`/projects/${pid}/sheets?revision=P02`)).body.total).toBe(1);
    expect((await admin.get(`/projects/${pid}/sheets?state=wip`)).body.total).toBe(0);
  });

  it("makes thumbnails of the sheet pages on the server, in the bulk lane, and serves them", async () => {
    expect(jobs.laneOf(SHEET_THUMBS_JOB)).toBe("bulk");
    const list = (await admin.get(`/projects/${pid}/sheets`)).body.sheets;
    const a101 = list.find((s: any) => s.number === "A-101");
    expect(a101.thumbnail).toBe(true);
    const img = await admin.get(`/projects/${pid}/sheets/${a101.id}/thumbnail`);
    expect(img.status).toBe(200);
    expect(img.raw.headers["content-type"]).toBe("image/jpeg");
    const bytes = img.raw.rawPayload;
    expect([bytes[0], bytes[1]]).toEqual([0xff, 0xd8]);
    expect(bytes.length).toBe(Number(img.raw.headers["content-length"]));
    // Another page of the same version is another range of the same stored object.
    const other = list.find((s: any) => s.number === "S-201");
    const img2 = await admin.get(`/projects/${pid}/sheets/${other.id}/thumbnail`);
    expect(img2.status).toBe(200);
    expect(Buffer.compare(img2.raw.rawPayload, bytes)).not.toBe(0);
    // Revalidation with the ETag.
    expect((await admin.get(`/projects/${pid}/sheets/${a101.id}/thumbnail`, { "if-none-match": String(img.raw.headers.etag) })).status).toBe(304);
    // Visibility follows the documents list; the preview DTO does not list the thumbnails.
    const x900 = list.find((s: any) => s.number === "X-900");
    expect((await member.get(`/projects/${pid}/sheets/${x900.id}/thumbnail`)).status).toBe(404);
    const preview = await admin.get(`/projects/${pid}/versions/${a101.versionId}/preview`);
    expect(preview.body.previews.map((p: any) => p.kind)).not.toContain("thumbs");

    // Start-up backfill: sheets read before the server made thumbnails are queued once.
    await handle.db.delete(versionPreviews).where(and(eq(versionPreviews.versionId, a101.versionId), eq(versionPreviews.kind, "thumbs")));
    expect((await admin.get(`/projects/${pid}/sheets`)).body.sheets.find((s: any) => s.id === a101.id).thumbnail).toBe(false);
    expect((await admin.get(`/projects/${pid}/sheets/${a101.id}/thumbnail`)).status).toBe(404);
    expect(await queueSheetThumbnailBackfill(handle.db, jobs)).toBe(1);
    expect(await queueSheetThumbnailBackfill(handle.db, jobs)).toBe(0);
    await jobs.drain();
    expect((await admin.get(`/projects/${pid}/sheets/${a101.id}/thumbnail`)).status).toBe(200);
  });

  it("follows the settings: WIP folders when chosen, after a rescan", async () => {
    expect((await member.put(`/projects/${pid}/sheet-settings`, { states: ["wip"] })).status).toBe(403);
    const s = await admin.put(`/projects/${pid}/sheet-settings`, { states: ["wip", "shared", "published"] });
    expect(s.body).toMatchObject({ states: ["wip", "shared", "published"], folderIds: [], canEdit: true });
    expect((await member.post(`/projects/${pid}/sheets/rescan`)).status).toBe(403);
    expect((await admin.post(`/projects/${pid}/sheets/rescan`)).body.queued).toBe(3);
    await jobs.drain();
    expect((await admin.get(`/projects/${pid}/sheets?state=wip`)).body.sheets.map((x: any) => x.number)).toEqual(["W-1"]);
    // Re-reading keeps one row per page.
    expect((await admin.get(`/projects/${pid}/sheets`)).body.total).toBe(6);
  });

  it("shows members only the sheets of folders they can see", async () => {
    const list = await member.get(`/projects/${pid}/sheets`);
    expect(list.body.sheets.map((s: any) => s.number)).toEqual(["A-101", "A-102", "Mimari Set-01", "S-201"]);
    const hidden = (await admin.get(`/projects/${pid}/sheets?q=X-900`)).body.sheets[0];
    expect((await member.get(`/projects/${pid}/sheets/${hidden.id}`)).status).toBe(404);
  });

  it("applies the task-team WIP rule (ISO 19650 team_only)", async () => {
    // View inherited from the project root shows the WIP sheet …
    await admin.put(`/projects/${pid}/folders/${rootId}/permissions`, { entries: [{ subjectType: "user", subjectId: memberId, level: "view" }] });
    await admin.put(`/projects/${pid}/folders/${secret}/permissions`, { mode: "replace", entries: [{ subjectType: "user", subjectId: memberId, level: "none" }] });
    const wipSheet = (await member.get(`/projects/${pid}/sheets?state=wip`)).body.sheets;
    expect(wipSheet.map((x: any) => x.number)).toEqual(["W-1"]);
    // … until the folder belongs to a team the member is not in and the project closes team WIP.
    const [team] = await handle.db.insert(projectRoles).values({ projectId: pid, name: "Alfa", kind: "task_team" }).returning();
    expect((await admin.put(`/projects/${pid}/folders/${wip}/owner-team`, { teamId: team!.id })).status).toBe(200);
    expect((await admin.put(`/projects/${pid}/cde/settings`, { wipPolicy: "team_only" })).status).toBe(200);
    expect((await member.get(`/projects/${pid}/sheets?state=wip`)).body.total).toBe(0);
    expect((await member.get(`/projects/${pid}/sheets/${wipSheet[0].id}`)).status).toBe(404);
    expect((await admin.get(`/projects/${pid}/sheets?state=wip`)).body.total).toBe(1);
    await admin.put(`/projects/${pid}/cde/settings`, { wipPolicy: "grants" });
    await admin.put(`/projects/${pid}/folders/${rootId}/permissions`, { mode: "replace", entries: [{ subjectType: "user", subjectId: memberId, level: "none" }] });
  });

  it("edits sheet metadata with edit permission and keeps it on re-extraction", async () => {
    const a102 = (await admin.get(`/projects/${pid}/sheets?q=A-102`)).body.sheets[0];
    // Download permission is not edit permission.
    expect((await member.patch(`/projects/${pid}/sheets/${a102.id}`, { title: "X" })).status).toBe(403);
    const r = await admin.patch(`/projects/${pid}/sheets/${a102.id}`, { title: "1. Kat Planı", discipline: "Mimari" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ title: "1. Kat Planı", discipline: "Mimari", edited: true });
    expect((await admin.post(`/projects/${pid}/versions/${a102.versionId}/sheets/extract`)).status).toBe(200);
    await jobs.drain();
    expect((await admin.get(`/projects/${pid}/sheets/${a102.id}`)).body.sheet).toMatchObject({ title: "1. Kat Planı", edited: true });
    const [row] = await handle.db.select().from(auditLog).where(and(eq(auditLog.projectId, pid), eq(auditLog.action, "sheet.updated")));
    expect(row?.details).toMatchObject({ after: { title: "1. Kat Planı" } });
  });

  it("creates a set, publishes it as a snapshot and follows new versions", async () => {
    const all = (await admin.get(`/projects/${pid}/sheets`)).body.sheets;
    const ids = all.filter((s: any) => ["A-101", "S-201"].includes(s.number)).map((s: any) => s.id);
    const created = await member.post(`/projects/${pid}/sheet-sets`, { name: "Tender set", sheetIds: ids });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    setId = created.body.id;
    expect(created.body.items.map((i: any) => i.number)).toEqual(["A-101", "S-201"]);
    expect((await admin.post(`/projects/${pid}/sheet-sets`, { name: "tender SET" })).status).toBe(409);
    // A sheet the member cannot see cannot be added.
    const x900 = all.find((s: any) => s.number === "X-900");
    expect((await member.post(`/projects/${pid}/sheet-sets/${setId}/items`, { sheetIds: [x900.id] })).status).toBe(404);
    const a102 = all.find((s: any) => s.number === "A-102");
    expect((await member.post(`/projects/${pid}/sheet-sets/${setId}/items`, { sheetIds: [a102.id] })).body.added).toBe(1);
    expect((await member.post(`/projects/${pid}/sheet-sets/${setId}/items/remove`, { keys: ["A-102"] })).body.removed).toBe(1);

    const issue1 = await member.post(`/projects/${pid}/sheet-sets/${setId}/publish`, { note: "Ihale" });
    expect(issue1.status, JSON.stringify(issue1.body)).toBe(200);
    expect(issue1.body).toMatchObject({ issue: 1, note: "Ihale" });
    expect(issue1.body.items.map((i: any) => [i.number, i.revision, i.page])).toEqual([
      ["A-101", "P01", 2],
      ["S-201", "P02", 4],
    ]);
    firstIssueVersion = issue1.body.items[0].versionId;

    // A new version of the drawing set: A-101 goes to P02.
    const v2 = [...SET_V1];
    v2[1] = { ...v2[1]!, rev: "P02" };
    expect((await admin.upload(`/projects/${pid}/folders/${shared}/files`, "Mimari Set.pdf", await drawingSet(v2))).status).toBe(200);
    await jobs.drain();

    const set = (await member.get(`/projects/${pid}/sheet-sets/${setId}`)).body;
    expect(set.items.find((i: any) => i.number === "A-101").sheet).toMatchObject({ revision: "P02", version: 2 });
    expect(set.publications).toHaveLength(1);
    // The published issue still holds version 1.
    const kept = (await member.get(`/projects/${pid}/sheet-sets/${setId}/issues/1`)).body;
    expect(kept.items[0]).toMatchObject({ number: "A-101", revision: "P01", versionId: firstIssueVersion });
    const issue2 = await member.post(`/projects/${pid}/sheet-sets/${setId}/publish`, {});
    expect(issue2.body.issue).toBe(2);
    expect(issue2.body.items[0]).toMatchObject({ revision: "P02", version: 2 });

    // History across versions.
    const a101 = set.items.find((i: any) => i.number === "A-101").sheet;
    const detail = (await member.get(`/projects/${pid}/sheets/${a101.id}`)).body;
    expect(detail.history.map((h: any) => [h.version, h.revision])).toEqual([
      [2, "P02"],
      [1, "P01"],
    ]);
    expect(detail.sets).toEqual([{ id: setId, name: "Tender set" }]);

    const audits = await handle.db.select().from(auditLog).where(and(eq(auditLog.projectId, pid), eq(auditLog.targetId, setId)));
    expect(audits.map((r) => r.action)).toEqual(
      expect.arrayContaining(["sheet_set.created", "sheet_set.items_added", "sheet_set.items_removed", "sheet_set.published"]),
    );
  });

  it("lets only the creator or a project administrator change a set", async () => {
    const other = await admin.post("/users", { email: "diger@7d.test", name: "Diğer", password: PW });
    await admin.post(`/projects/${pid}/members`, { email: "diger@7d.test" });
    await admin.put(`/projects/${pid}/folders/${shared}/permissions`, {
      entries: [
        { subjectType: "user", subjectId: memberId, level: "view_download" },
        { subjectType: "user", subjectId: other.body.id, level: "view" },
      ],
    });
    const diger = api(await login("diger@7d.test"));
    const set = (await diger.get(`/projects/${pid}/sheet-sets/${setId}`)).body;
    expect(set).toMatchObject({ canManage: false, issue: 2 });
    expect((await diger.post(`/projects/${pid}/sheet-sets/${setId}/publish`, {})).status).toBe(403);
    expect((await diger.patch(`/projects/${pid}/sheet-sets/${setId}`, { name: "Y" })).status).toBe(403);
    expect((await admin.patch(`/projects/${pid}/sheet-sets/${setId}`, { description: "Ihale paftalari" })).status).toBe(200);
  });

  it("exports the sheet list as CSV and XLSX and a set as a zip of PDFs", async () => {
    const csv = await member.get(`/projects/${pid}/sheets/export?format=csv`, { "accept-language": "en" });
    expect(csv.status).toBe(200);
    expect(csv.raw.headers["content-type"]).toContain("text/csv");
    const lines = String(csv.raw.body).replace(/^﻿/, "").trim().split("\r\n");
    expect(lines[0]).toBe("No.;Sheet Number;Title;Discipline;Revision;Suitability;Date;Status;File;Page");
    expect(lines[1]).toMatch(/^1;A-101;ZEMIN KAT PLANI;MIMARI;P02;;2026-03-15;Shared;Mimari Set.pdf;2$/);
    expect(lines).toHaveLength(5);

    const tr = await app.inject({
      method: "GET",
      url: `/api/v1/projects/${pid}/sheet-sets/${setId}/export?format=xlsx&issue=1`,
      headers: { cookie: await login("uye@7d.test"), "accept-language": "tr" },
    });
    expect(tr.statusCode).toBe(200);
    expect(tr.headers["content-type"]).toContain("spreadsheetml");
    expect(tr.headers["content-disposition"]).toContain("SHT-Tender%20set-issue-01.xlsx");
    const sheetXml = readZip(tr.rawPayload).get("xl/worksheets/sheet1.xml")!().toString("utf8");
    expect(sheetXml).toContain("Pafta No");
    expect(sheetXml).toContain("A-101");
    expect(sheetXml).toContain("P01");

    expect((await member.get(`/projects/${pid}/sheets/export?format=pdf`)).status).toBe(400);

    const zip = await member.get(`/projects/${pid}/sheet-sets/${setId}/zip?issue=1`);
    expect(zip.status).toBe(200);
    expect(zip.raw.headers["content-type"]).toBe("application/zip");
    const entries = [...readZip(zip.raw.rawPayload).keys()];
    // Both sheets of issue 1 are pages of one PDF version: one file in the zip.
    expect(entries).toEqual(["Mimari Set (V1).pdf"]);
  });

  it("hides sets' sheets the caller cannot see and deletes a set", async () => {
    const all = (await admin.get(`/projects/${pid}/sheets`)).body.sheets;
    const x900 = all.find((s: any) => s.number === "X-900");
    const own = await admin.post(`/projects/${pid}/sheet-sets`, { name: "Construction issue 03", sheetIds: [x900.id] });
    expect(own.status).toBe(201);
    const seen = (await member.get(`/projects/${pid}/sheet-sets/${own.body.id}`)).body;
    expect(seen).toMatchObject({ items: [], hidden: 1 });
    expect((await member.get(`/projects/${pid}/sheets?setId=${own.body.id}`)).body.total).toBe(0);
    expect((await member.del(`/projects/${pid}/sheet-sets/${own.body.id}`)).status).toBe(403);
    expect((await admin.del(`/projects/${pid}/sheet-sets/${own.body.id}`)).status).toBe(200);
    expect((await admin.get(`/projects/${pid}/sheet-sets`)).body.sets.map((s: any) => s.name)).toEqual(["Tender set"]);
  });
});

describe("CASK: 상태 없는 폴더의 도면도 도면이 된다", () => {
  it("폴더를 따로 고르지 않았으면 상태 없는 폴더에 올린 도면이 목록에 나오고, WIP 는 여전히 빠진다", async () => {
    const admin = api(await login("admin@7d.test"));
    const p = await admin.post("/projects", { code: "CSK", name: "Cask", template: "empty" });
    expect(p.status, JSON.stringify(p.body)).toBe(200);
    const pid = p.body.id;
    const plain = (await admin.post(`/projects/${pid}/folders`, { parentId: p.body.rootFolderId, name: "받은 도면" })).body.id;
    const wip = (await admin.post(`/projects/${pid}/folders`, { parentId: p.body.rootFolderId, name: "작업" })).body.id;
    expect((await admin.patch(`/projects/${pid}/folders/${wip}`, { state: "wip" })).status).toBe(200);
    expect((await admin.upload(`/projects/${pid}/folders/${plain}/files`, "받은.pdf", await drawingSet([{ no: "C-101", title: "CASK" }]))).status).toBe(200);
    expect((await admin.upload(`/projects/${pid}/folders/${wip}/files`, "작업.pdf", await drawingSet([{ no: "W-9", title: "WIP" }]))).status).toBe(200);
    await jobs.drain();
    const list = await admin.get(`/projects/${pid}/sheets`);
    expect(list.body.sheets.map((s: any) => s.number)).toEqual(["C-101"]);
  });
});

describe("title-block template and OCR of scanned sheets (API)", () => {
  let admin: Api;
  let member: Api;
  let pid: string;
  let folderId: string;
  const sheetOf = async (q: string) => (await admin.get(`/projects/${pid}/sheets?q=${encodeURIComponent(q)}`)).body.sheets as any[];

  it("reads the title block of a scanned page with OCR, offline", async () => {
    admin = api(await login("admin@7d.test"));
    member = api(await login("uye@7d.test"));
    const p = await admin.post("/projects", { code: "OCR", name: "Scans", template: "empty" });
    pid = p.body.id;
    expect((await admin.post(`/projects/${pid}/members`, { email: "uye@7d.test" })).status).toBe(200);
    folderId = (await admin.post(`/projects/${pid}/folders`, { parentId: p.body.rootFolderId, name: "Shared" })).body.id;
    await admin.patch(`/projects/${pid}/folders/${folderId}`, { state: "shared" });

    const scan = await scannedSheet((put) => scannedBlock(put, { no: "A-301", title: "KESIT A-A", rev: "P03" }));
    expect(scan.length).toBeLessThan(150_000);
    // No text layer.
    expect((await extractPdfText({ data: new Uint8Array(scan) })).pages[0]!.items).toEqual([]);
    expect((await admin.upload(`/projects/${pid}/folders/${folderId}/files`, "Tarama.pdf", scan)).status).toBe(200);
    await jobs.drain();
    const [sheet] = await sheetOf("Tarama");
    expect(sheet).toMatchObject({
      number: "A-301",
      numberSource: "titleblock",
      title: expect.stringMatching(/^KES[Iİ]T A-A$/),
      revision: "P03",
      discipline: "MIMARI",
      date: "2026-03-15",
      readBy: "ocr",
      fromTemplate: false,
    });
    expect(sheet.ocrConfidence).toBeGreaterThan(0.6);
    expect(sheet.ocrConfidence).toBeLessThanOrEqual(1);
    const settings = (await member.get(`/projects/${pid}/sheet-settings`)).body;
    expect(settings).toMatchObject({ ocr: true, ocrInstance: true, titleBlock: null, canEdit: false });
  }, 60_000);

  it("reads with the project's template first, falls back to automatic reading and keeps manual edits", async () => {
    expect((await admin.upload(`/projects/${pid}/folders/${folderId}/files`, "Custom.pdf", await customSheet({ no: "M-501", title: "BOILER ROOM", rev: "C02" }))).status).toBe(200);
    await jobs.drain();
    const [before] = await sheetOf("Custom");
    expect(before).toMatchObject({ number: "WRONG-1", readBy: "text", fromTemplate: false });

    // Try the template on the sheet before saving it (project administrators).
    expect((await member.post(`/projects/${pid}/sheets/${before.id}/template-preview`, { titleBlock: CUSTOM_TEMPLATE })).status).toBe(403);
    const preview = await admin.post(`/projects/${pid}/sheets/${before.id}/template-preview`, { titleBlock: CUSTOM_TEMPLATE });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body).toMatchObject({ number: "M-501", title: "BOILER ROOM", revision: "C02", fromTemplate: true });
    expect((await admin.get(`/projects/${pid}/sheets/${before.id}`)).body).toMatchObject({ canManage: true, sheet: { number: "WRONG-1" } });

    expect((await member.put(`/projects/${pid}/sheet-settings`, { titleBlock: CUSTOM_TEMPLATE })).status).toBe(403);
    const bad = await admin.put(`/projects/${pid}/sheet-settings`, { titleBlock: { landscape: { box: { x0: 0.5, y0: 0.5, x1: 0.5, y1: 0.9 }, fields: [] }, portrait: null } });
    expect(bad.status).toBe(400);
    const saved = await admin.put(`/projects/${pid}/sheet-settings`, { titleBlock: { ...CUSTOM_TEMPLATE, sample: { versionId: before.versionId, page: 1 } } });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.titleBlock.landscape.fields.map((f: any) => f.key)).toEqual(["number", "title", "revision"]);
    expect(saved.body.states).toEqual(["shared", "published"]);

    // Read Again applies the template to the sheets already there.
    expect((await admin.post(`/projects/${pid}/sheets/rescan`)).body.queued).toBe(2);
    await jobs.drain();
    const [after] = await sheetOf("Custom");
    expect(after).toMatchObject({ id: before.id, number: "M-501", title: "BOILER ROOM", revision: "C02", fromTemplate: true });
    // The scanned sheet (other layout) still gets its values from the automatic reader inside the rectangle.
    const [scan] = await sheetOf("Tarama");
    expect(scan).toMatchObject({ number: "A-301", readBy: "ocr" });

    // A person's correction survives the next reading (number, title, discipline), the revision is read again.
    expect((await admin.patch(`/projects/${pid}/sheets/${after.id}`, { title: "Kazan Dairesi" })).status).toBe(200);
    await admin.post(`/projects/${pid}/sheets/rescan`);
    await jobs.drain();
    expect((await sheetOf("Custom"))[0]).toMatchObject({ number: "M-501", title: "Kazan Dairesi", revision: "C02", edited: true });
  });

  it("reads a scanned sheet inside the template's rectangle", async () => {
    const scan = await scannedSheet((put) => customBlock(put, { no: "M-502", title: "PUMP ROOM", rev: "C01" }));
    expect((await admin.upload(`/projects/${pid}/folders/${folderId}/files`, "Custom Scan.pdf", scan)).status).toBe(200);
    await jobs.drain();
    const [sheet] = await sheetOf("Custom Scan");
    // The decoy at the top left is outside the rectangle: OCR never read it.
    expect(sheet).toMatchObject({ number: "M-502", title: "PUMP ROOM", revision: "C01", readBy: "ocr", fromTemplate: true });
  }, 60_000);

  it("follows the project's and the installation's OCR switches", async () => {
    const scan = () => scannedSheet((put) => scannedBlock(put, { no: "A-302", title: "KESIT B-B", rev: "P01" }));
    expect((await admin.put(`/projects/${pid}/sheet-settings`, { ocr: false })).body).toMatchObject({ ocr: false, titleBlock: { landscape: expect.any(Object) } });
    await admin.upload(`/projects/${pid}/folders/${folderId}/files`, "Kapali.pdf", await scan());
    await jobs.drain();
    expect((await sheetOf("Kapali"))[0]).toMatchObject({ number: "Kapali", numberSource: "filename", readBy: null, ocrConfidence: null });
    await admin.put(`/projects/${pid}/sheet-settings`, { ocr: true });

    // The installation switch: system administrators only.
    expect((await member.get("/admin/sheets-ocr")).status).toBe(403);
    expect((await member.put("/admin/sheets-ocr", { enabled: false })).status).toBe(403);
    expect((await admin.get("/admin/sheets-ocr")).body).toEqual({ enabled: true, disabledByEnv: false, languages: ["eng", "tur"], dpi: 300 });
    expect((await admin.put("/admin/sheets-ocr", { enabled: false })).body).toMatchObject({ enabled: false });
    expect((await admin.get(`/projects/${pid}/sheet-settings`)).body).toMatchObject({ ocr: true, ocrInstance: false });
    await admin.post(`/projects/${pid}/versions/${(await sheetOf("Kapali"))[0].versionId}/sheets/extract`);
    await jobs.drain();
    expect((await sheetOf("Kapali"))[0]).toMatchObject({ readBy: null });
    const [row] = await handle.db.select().from(auditLog).where(eq(auditLog.action, "settings.sheets_ocr_updated"));
    expect(row?.details).toEqual({ before: true, after: false });

    expect((await admin.put("/admin/sheets-ocr", { enabled: true })).body.enabled).toBe(true);
    await admin.post(`/projects/${pid}/versions/${(await sheetOf("Kapali"))[0].versionId}/sheets/extract`);
    await jobs.drain();
    expect((await sheetOf("Kapali"))[0]).toMatchObject({ number: "A-302", readBy: "ocr" });
  }, 60_000);
});

describe("sheets (#207 P2): check after reading, short number, PDF merge, set comparison", () => {
  let admin: Api;
  let viewer: Api;
  let pid: string;
  let shared: string;

  const numbers = async (who: Api = admin) => (await who.get(`/projects/${pid}/sheets`)).body.sheets.map((s: any) => s.number);

  it("keeps new sheets out of the list until they are checked and confirmed", async () => {
    admin = api(await login("admin@7d.test"));
    const viewerId = (await admin.post("/users", { email: "bakan@7d.test", name: "Bakan", password: PW })).body.id;
    viewer = api(await login("bakan@7d.test"));
    const p = await admin.post("/projects", { code: "SCK", name: "Sheets Check", template: "empty" });
    pid = p.body.id;
    await admin.post(`/projects/${pid}/members`, { email: "bakan@7d.test" });
    shared = (await admin.post(`/projects/${pid}/folders`, { parentId: p.body.rootFolderId, name: "Shared" })).body.id;
    await admin.patch(`/projects/${pid}/folders/${shared}`, { state: "shared" });
    await admin.put(`/projects/${pid}/folders/${shared}/permissions`, { entries: [{ subjectType: "user", subjectId: viewerId, level: "view" }] });
    expect((await admin.put(`/projects/${pid}/sheet-settings`, { confirmAfterReading: true })).body.confirmAfterReading).toBe(true);

    await admin.upload(`/projects/${pid}/folders/${shared}/files`, "Set.pdf", await drawingSet([
      { no: "PRJ-ABC-ZZ-01-DR-A-0101", title: "ZEMIN" },
      { no: "PRJ-ABC-ZZ-01-DR-A-0102", title: "BIRINCI" },
    ]));
    await jobs.drain();
    expect(await numbers()).toEqual([]);
    const pending = await admin.get(`/projects/${pid}/sheets/pending`);
    expect(pending.body.total).toBe(2);
    const [group] = pending.body.groups;
    expect(group).toMatchObject({ fileName: "Set.pdf", version: 1, canEdit: true });
    expect(group.sheets.map((s: any) => [s.number, s.shortNumber, s.pending])).toEqual([
      ["PRJ-ABC-ZZ-01-DR-A-0101", "A-0101", true],
      ["PRJ-ABC-ZZ-01-DR-A-0102", "A-0102", true],
    ]);
    // A viewer sees what waits but may not confirm it.
    expect((await viewer.get(`/projects/${pid}/sheets/pending`)).body.groups[0].canEdit).toBe(false);
    expect((await viewer.post(`/projects/${pid}/sheets/confirm`, { items: [{ id: group.sheets[0].id }] })).status).toBe(403);

    const ok = await admin.post(`/projects/${pid}/sheets/confirm`, {
      items: [{ id: group.sheets[0].id }, { id: group.sheets[1].id, title: "BIRINCI KAT", shortNumber: "A2" }],
    });
    expect(ok.body).toEqual({ confirmed: 2, changed: 1 });
    expect(await numbers()).toEqual(["PRJ-ABC-ZZ-01-DR-A-0101", "PRJ-ABC-ZZ-01-DR-A-0102"]);
    const list = (await admin.get(`/projects/${pid}/sheets`)).body.sheets;
    expect(list.map((s: any) => [s.shortNumber, s.title, s.pending])).toEqual([
      ["A-0101", "ZEMIN", false],
      ["A2", "BIRINCI KAT", false],
    ]);
    expect((await admin.get(`/projects/${pid}/sheets/pending`)).body.total).toBe(0);
    const [entry] = await handle.db.select().from(auditLog).where(and(eq(auditLog.projectId, pid), eq(auditLog.action, "sheet.confirmed")));
    expect(entry!.details).toMatchObject({ count: 2 });

    // Read again: a checked page stays checked and keeps the corrected values.
    await admin.post(`/projects/${pid}/versions/${list[0].versionId}/sheets/extract`);
    await jobs.drain();
    expect((await admin.get(`/projects/${pid}/sheets`)).body.sheets.map((s: any) => s.title)).toEqual(["ZEMIN", "BIRINCI KAT"]);
  });

  it("merges chosen PDF sheets into one PDF in the bulk lane", async () => {
    const { SHEET_MERGE_JOB } = await import("../../src/sheets/check-merge.js");
    expect(jobs.laneOf(SHEET_MERGE_JOB)).toBe("bulk");
    const list = (await admin.get(`/projects/${pid}/sheets`)).body.sheets;
    const started = await admin.post(`/projects/${pid}/sheets/merge`, { sheetIds: [list[1].id, list[0].id], name: "Birleşik" });
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    expect(started.body).toMatchObject({ status: "pending", pageCount: 2, name: "Birleşik" });
    await jobs.drain();
    const done = await admin.get(`/projects/${pid}/sheets/merges/${started.body.id}`);
    expect(done.body.status).toBe("ready");
    // Only the requester sees the merge.
    expect((await viewer.get(`/projects/${pid}/sheets/merges/${started.body.id}`)).status).toBe(404);
    const dl = await admin.get(`/projects/${pid}/sheets/merges/${started.body.id}/download`);
    expect(dl.raw.headers["content-type"]).toBe("application/pdf");
    const merged = await PDFDocument.load(dl.raw.rawPayload);
    expect(merged.getPageCount()).toBe(2);
    // A viewer without the download right may not merge.
    expect((await viewer.post(`/projects/${pid}/sheets/merge`, { sheetIds: [list[0].id] })).status).toBe(403);
  });

  it("compares two sets or issues by sheet number", async () => {
    const list = (await admin.get(`/projects/${pid}/sheets`)).body.sheets;
    const a = (await admin.post(`/projects/${pid}/sheet-sets`, { name: "İhale", sheetIds: [list[0].id] })).body.id;
    expect((await admin.post(`/projects/${pid}/sheet-sets/${a}/publish`, {})).status).toBe(200);
    const b = (await admin.post(`/projects/${pid}/sheet-sets`, { name: "Uygulama", sheetIds: [list[0].id, list[1].id] })).body.id;
    const r = await admin.get(`/projects/${pid}/sheet-sets/compare?a=${a}:1&b=${b}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.a).toMatchObject({ name: "İhale", issue: 1 });
    expect(r.body.b).toMatchObject({ name: "Uygulama", issue: null });
    expect(r.body.rows.map((x: any) => [x.number, x.change])).toEqual([
      ["PRJ-ABC-ZZ-01-DR-A-0101", "same"],
      ["PRJ-ABC-ZZ-01-DR-A-0102", "added"],
    ]);
    expect(r.body.counts).toEqual({ added: 1, removed: 0, changed: 0, same: 1 });
    expect((await admin.get(`/projects/${pid}/sheet-sets/compare?a=${b}&b=${a}:1`)).body.counts.removed).toBe(1);
    expect((await admin.get(`/projects/${pid}/sheet-sets/compare?a=${a}:9&b=${b}`)).status).toBe(404);
  });
});
