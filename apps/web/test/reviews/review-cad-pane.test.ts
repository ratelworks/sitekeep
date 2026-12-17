// 검토 화면 도면 칸: CASK 뷰어는 한 페이지에 하나 — 먼저 연 칸이 그리고, 닫히면 기다리던 칸이 이어받는다.
import { describe, expect, it } from "vitest";
import { claimPane } from "../../src/features/reviews/components/ReviewCadPane";

describe("검토 화면 도면 칸 사용권", () => {
  it("먼저 연 칸만 그리고, 그 칸이 닫히면 남은 칸이 이어받는다", () => {
    const got: string[] = [];
    const a = {};
    const b = {};
    const releaseA = claimPane(a, () => got.push("a"));
    const releaseB = claimPane(b, () => got.push("b"));
    expect(got).toEqual(["a"]);
    releaseA();
    expect(got).toEqual(["a", "b"]);
    releaseB();
    // 아무도 없으면 새 칸이 바로 그린다
    const releaseC = claimPane({}, () => got.push("c"));
    expect(got).toEqual(["a", "b", "c"]);
    releaseC();
  });

  it("기다리던 칸이 먼저 닫히면 대기열에서 빠진다", () => {
    const got: string[] = [];
    const releaseA = claimPane({}, () => got.push("a"));
    const releaseB = claimPane({}, () => got.push("b"));
    releaseB();
    releaseA();
    expect(got).toEqual(["a"]);
  });
});
