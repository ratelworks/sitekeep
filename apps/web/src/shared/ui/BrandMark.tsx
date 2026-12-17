/**
 * CASK 로고(public/brand/cask-mark.svg) — 선으로 그린 통(cask), 대표 2026-12-14 시안에서 고름. 글자색을 따라 칠한다(다크 테마 포함).
 * 수정한 포크는 자기 이름·로고를 쓴다(SiteKeep TRADEMARKS.md) — SiteKeep 그림은 그리지 않는다.
 */
export function BrandMark({ size = 28 }: { size?: number }) {
  // 선으로 그린 통 — 위 테두리(타원)·몸통·테 두 줄(대표 2026-12-14 「CASK 층별 검토」 시안 로고)
  return (
    <svg className="brand-mark" width={size} height={size} viewBox="-1 -1 26 28" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <ellipse cx="12" cy="4" rx="9" ry="3" /><path d="M3 4Q0 13 3 22Q12 28 21 22Q24 13 21 4M2 10Q12 15 22 10M2 17Q12 22 22 17" />
    </svg>
  );
}

// 제품 이름은 번역하지 않는다(docs/brand/README.md). 덧붙임 글 없이 「CASK」만(대표 2026-12-14 "로고 없이 CASK만").
const NAME = "CASK";

/** 「CASK」 글자 로고 — 글자색, Presentation 900(theme-cask.css). */
export function BrandName() {
  return <span className="brand-name"><span className="brand-name-site">{NAME}</span></span>;
}
