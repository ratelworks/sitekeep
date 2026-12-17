/** API client for the in-browser viewers (preview derivatives, PDF of office files, media). */
import type { CaskSeparation, ConvertersDto, PreviewKind, SheetPreviewDto, VersionPreviewDto } from "@sitekeep/shared";
import { i18n } from "../../i18n";
import { ApiError, request } from "./client";

/** CASK cask.sheets/1 중 뷰어가 쓰는 칸. */
export interface CaskSheet {
  id: string;
  bbox: [number, number, number, number];
  number: { text: string } | null;
  title: { text: string } | null;
  drawnTitle: { text: string } | null;
  floor: { text: string; level: number | null } | null;
  discipline: { text: string } | null;
}
/** 직전 판 대비 바뀐 곳 하나(새 판 모형 공간 좌표). */
export interface CaskChangeMark {
  status: "added" | "removed" | "changed" | "moved";
  kind: "text" | "block";
  x: number;
  y: number;
  label: string;
  before?: string;
  handle: string;
}

/** 검토 묶음 — 가까운 변경을 한데 모은 자리(새 판 좌표) */
export interface CaskChangeCluster {
  bbox: [number, number, number, number];
  items: number;
  counts: Partial<Record<CaskChangeMark["status"] | "other", number>>;
  marks: CaskChangeMark[];
}

export interface CaskChanges {
  base: { versionId: string; version: number } | null;
  sheets: {
    page: number;
    number: string | null;
    title: string | null;
    match: string;
    marks: CaskChangeMark[];
    clusters?: CaskChangeCluster[];
    shapes?: { added: number; removed: number; moved?: number };
    comparable?: boolean;
    renumberedFrom?: string | null;
    redrawn?: boolean;
    shapesSkipped?: boolean;
    extent?: number;
  }[];
  removedSheets: { number: string | null; title: string | null }[];
  /** 거짓이면 두 판의 도면 단위가 달라 표시하지 않는다 */
  comparable: boolean;
  /** 두 판 모두 도면 단위가 적혀 있지 않다 */
  unitsUnknown?: boolean;
  warnings: string[];
  note: string;
  reason?: string;
}

export interface CaskSheets {
  schema: "cask.sheets/1";
  sheets: CaskSheet[];
  separation?: CaskSeparation;
}

const base = (pid: string, vid: string) => `/api/v1/projects/${pid}/versions/${vid}`;

export const viewersApi = {
  preview: (pid: string, vid: string) => request<VersionPreviewDto>("GET", `/projects/${pid}/versions/${vid}/preview`),
  requestPreview: (pid: string, vid: string, kind: PreviewKind) =>
    request<VersionPreviewDto>("POST", `/projects/${pid}/versions/${vid}/preview/${kind}`, {}),
  previewUrl: (pid: string, vid: string, kind: PreviewKind) => `${base(pid, vid)}/preview/${kind}`,
  /** The PDF itself, or the PDF made from an office file (used by the PDF viewer). */
  pdfUrl: (pid: string, vid: string) => `${base(pid, vid)}/pdf`,
  /** Original content inline, with byte ranges (images, video, audio, text, DXF, office files for the browser viewers). */
  mediaUrl: (pid: string, vid: string) => `${base(pid, vid)}/media`,
  async sheet(pid: string, vid: string): Promise<SheetPreviewDto> {
    const res = await fetch(viewersApi.previewUrl(pid, vid, "sheet"), { credentials: "same-origin" });
    if (!res.ok) throw new ApiError(res.status, i18n.t("shell:apiErrors.sheet", { status: res.status }));
    return (await res.json()) as SheetPreviewDto;
  },
  async bytes(url: string): Promise<ArrayBuffer> {
    const res = await fetch(url, { credentials: "same-origin" });
    if (!res.ok) throw new ApiError(res.status, i18n.t("shell:apiErrors.file", { status: res.status }));
    return res.arrayBuffer();
  },
  converters: () => request<ConvertersDto>("GET", "/admin/converters"),
  /** CASK: 직전 판과의 비교 도면(그대로 회색·바뀐 것만 색). */
  caskCompareDxfUrl: (pid: string, vid: string) => `${base(pid, vid)}/cask/changes/dxf`,
  /** 선택마다 다른 주소로 캐시하고, 중계 서버가 실제로 그 조합을 보냈을 때만 연다. */
  async caskDxf(pid: string, vid: string, parts?: string): Promise<ArrayBuffer> {
    const url = `${base(pid, vid)}/cask/dxf`;
    if (parts === undefined) return viewersApi.bytes(url);
    const res = await fetch(`${url}?parts=${encodeURIComponent(parts)}`, { credentials: "same-origin" });
    if (!res.ok || res.headers.get("X-Cask-Parts") !== parts) {
      const status = res.ok ? 502 : res.status;
      throw new ApiError(status, i18n.t("shell:apiErrors.file", { status }));
    }
    return res.arrayBuffer();
  },
  /** CASK: 직전 판에서 바뀐 곳(도곽마다 표시 좌표). */
  async caskChanges(pid: string, vid: string): Promise<CaskChanges> {
    const res = await fetch(`${base(pid, vid)}/cask/changes`, { credentials: "same-origin" });
    if (!res.ok) throw new ApiError(res.status, i18n.t("shell:apiErrors.file", { status: res.status }));
    return (await res.json()) as CaskChanges;
  },
  /** CASK: 이 판의 도곽들(cask.sheets/1). */
  async caskSheets(pid: string, vid: string): Promise<CaskSheets> {
    const res = await fetch(`${base(pid, vid)}/cask/sheets`, { credentials: "same-origin" });
    if (!res.ok) throw new ApiError(res.status, i18n.t("shell:apiErrors.file", { status: res.status }));
    return (await res.json()) as CaskSheets;
  },
};

/** UTF-8 when valid, else Windows-1254 (older Turkish text files). */
export function decodeText(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  const start = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(start));
  } catch {
    return new TextDecoder("windows-1254").decode(bytes);
  }
}
