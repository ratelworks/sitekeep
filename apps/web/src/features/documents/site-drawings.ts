import type { DrawingSheetDto } from "@sitekeep/shared";

type Sheet = Pick<DrawingSheetDto, "id" | "fileId" | "versionId" | "fileName" | "current" | "format">;

/** 도곽을 여러 장 골라도 같은 최신 판을 한 번만 복원한다. 이전 판을 새 판으로 바꾸지 않는다. */
export function siteDrawings(sheets: Sheet[], selected?: Set<string>) {
  const files = new Map<string, { id: string; name: string; latest: { id: string } }>();
  const checked = new Set<string>();
  for (const s of sheets) {
    if (!s.current || !["dwg", "dxf"].includes(s.format)) continue;
    if (selected?.has(s.id)) checked.add("file:" + s.fileId);
    files.set(s.versionId, { id: s.fileId, name: s.fileName, latest: { id: s.versionId } });
  }
  return { files: [...files.values()], checked };
}
