import { expect, it } from "vitest";
import { siteDrawings } from "../../src/features/documents/site-drawings";

it("선택한 도곽의 최신 CAD 판만 한 번 포함하고 구판의 선택을 승계하지 않는다", () => {
  const sheet = { id: "plan", fileId: "A", fileName: "A.dwg", versionId: "A2", format: "dwg", current: true };
  const result = siteDrawings([
    sheet, { ...sheet, id: "schedule" }, { ...sheet, id: "copy", format: "pdf" },
    { ...sheet, id: "past", fileId: "B", current: false, versionId: "B1" },
    { ...sheet, id: "today", fileId: "B", fileName: "B.dxf", format: "dxf", versionId: "B2" },
  ], new Set(["schedule", "past"]));
  expect(result.files.map((row) => row.latest.id)).toEqual(["A2", "B2"]);
  expect([...result.checked]).toEqual(["file:A"]);
});
