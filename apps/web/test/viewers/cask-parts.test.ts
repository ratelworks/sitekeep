import { afterEach, describe, expect, it, vi } from "vitest";
import type { CaskSeparation, CaskText } from "@sitekeep/shared";
import { viewersApi } from "../../src/shared/api/api-viewers";
import { separationFor } from "../../src/viewers/cask/CaskCadViewer";
import { sheetTexts } from "../../src/viewers/cask/CaskParts";

const text: CaskText = { sheetId: "S1", text: "원문", handle: "A", group: "law", x: 5, y: 3, height: 2 };
const data: CaskSeparation = {
  schema: "cask.separation/1",
  groups: [
    { id: "body", label: "도면 본체", count: 10 },
    { id: "dimensions", label: "치수", count: 0, hasNested: true },
    { id: "instructions", label: "시공 지시", count: 0 },
    { id: "law", label: "법령", count: 2 },
  ],
  texts: [text, { ...text, sheetId: "S2", text: "다음 장" }, { ...text, sheetId: null, text: "도곽 밖" }],
};

afterEach(() => vi.unstubAllGlobals());

describe("도면 정보 분리", () => {
  it("이전 응답은 원본으로 열고, 블록 안에만 있는 정보도 선택할 수 있다", () => {
    expect(separationFor()).toBeUndefined();
    expect(separationFor({ ...data, groups: [] })).toBeUndefined();
    expect(separationFor(data)?.groups.map((g) => g.id)).toEqual(["body", "dimensions", "law"]);
    const noBody = separationFor({ ...data, groups: data.groups.slice(1) });
    expect(noBody?.groups.map((g) => g.id)).toEqual(["dimensions", "law"]);
  });

  it("현 도곽, 다음 도곽, 도곽 밖을 섞지 않고 도곽이 없는 파일에서는 전체 글자를 찾는다", () => {
    expect(sheetTexts(data.texts, "S1")).toEqual([text]);
    expect(sheetTexts(data.texts, "S2").map((x) => x.text)).toEqual(["다음 장"]);
    expect(sheetTexts(data.texts, "S2", true).map((x) => x.text)).toEqual(["도곽 밖"]);
    expect(sheetTexts(data.texts)).toHaveLength(3);
  });

  it("원본과 선택 조합이 서로 다른 주소를 쓴다", async () => {
    const fetch = vi.fn().mockResolvedValueOnce(new Response("original"))
      .mockResolvedValueOnce(new Response("filtered", { headers: { "X-Cask-Parts": "body,law" } }));
    vi.stubGlobal("fetch", fetch);
    const read = async (parts?: string) => new TextDecoder().decode(await viewersApi.caskDxf("p", "v", parts));
    expect(await read()).toBe("original");
    expect(await read("body,law")).toBe("filtered");
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "/api/v1/projects/p/versions/v/cask/dxf",
      "/api/v1/projects/p/versions/v/cask/dxf?parts=body%2Claw",
    ]);
  });

  it("이전 중계 서버가 선택을 무시하거나 다른 조합으로 회신하면 원본을 분리 도면으로 그리지 않는다", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response("original"))
      .mockResolvedValueOnce(new Response("mismatch", { headers: { "X-Cask-Parts": "law" } })));
    await expect(viewersApi.caskDxf("p", "v", "body")).rejects.toMatchObject({ status: 502 });
    await expect(viewersApi.caskDxf("p", "v", "body")).rejects.toMatchObject({ status: 502 });
  });
});
