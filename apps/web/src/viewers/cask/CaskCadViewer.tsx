/**
 * CASK 도면 뷰어 — MLightCAD(@mlightcad/cad-simple-viewer, MIT)로 CASK 가 바꾼 표준 DXF 를 그리고,
 * CASK 가 나눈 도곽(cask.sheets/1)마다 그 범위로 확대해 보여 준다.
 *   - 도면 바이트: GET …/cask/dxf?parts=body,dimensions (선택을 생략하면 원본 전체)
 *   - 도곽: GET …/cask/sheets (도곽마다 범위·도면번호·도면명·층·공종과 선택 가능한 정보·원문)
 *   - 비교 보기: GET …/cask/changes/dxf (AutoCAD DWG Compare 방식 — 그대로 회색, 더해짐 녹색·빠짐 빨강·바뀜 주황·옮김 파랑)
 *   - 바뀐 곳: GET …/cask/changes (직전 판과 도곽마다 비교 — 글자·블록의 더해짐·빠짐·바뀜·옮김, 새 판 좌표)
 * 주소의 ?page=N 은 N 번째 도곽을 연다(도면 목록 카드와 같은 번호). MLightCAD 문서 관리자는 한 화면에
 * 하나뿐이라(싱글턴) 열 때 이전 것을 닫고 만든다. 이 뷰어는 서버가 info.caskEngine 을 알릴 때만 열린다(OpenPage).
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import { CASK_PARTS, type CaskPart, type CaskSeparation, type CaskText } from "@sitekeep/shared";
import { viewersApi, type CaskChangeCluster, type CaskChanges, type CaskSheet, type CaskSheets } from "../../shared/api/api-viewers";
import { CaskParts } from "./CaskParts";
import { Icon } from "../../shared/ui/Icon";
import type { ViewerProps } from "../types";

/** 도곽에 맞춰 확대할 때 둘레 여백(도곽 폭에 대한 비율). */
const SHEET_MARGIN = 0.02;
/** MLightCAD MTEXT 작업자 — scripts/copy-worker.mjs 가 public/cask/ 에 둔다(기본값은 상대 경로라 /projects/… 에서 깨진다). */
const MTEXT_WORKER = "/cask/mtext-renderer-worker.js";

/** MLightCAD 대체 글꼴 사슬 — 한국어(malgun → whgtxt → whgdtxt). */
const FONT_PRESET = "korean";
/** 첫 장면을 기다리는 최대 시간(큰 도면도 이 뒤엔 확대를 건다). */
const SCENE_WAIT_MS = 20_000;
/** 끄는 MLightCAD 자체 화면 설정. */
const HIDDEN_CHROME = [
  "isShowCommandLine",
  "isShowViewCubeCompass",
  "isShowCoordinate",
  "isShowToolbar",
  "isShowShortCutToolbar",
  "isShowRibbon",
  "isShowLanguageSelector",
  "isShowEntityInfo",
  "isShowStats",
] as const;

type Manager = import("@mlightcad/cad-simple-viewer").AcApDocManager;

/**
 * MLightCAD 자체 도구막대에서 빼는 것 — 도면을 「보는」 데 쓰지 않는 것만 뺀다.
 * 남는 것: 이동·선택, 확대(전체·창), 레이어 켜고 끄기, 글자 찾기, 재기(거리·면적·각도…), 흰 바탕 읽기, 바탕색, 그림으로 내보내기.
 *   - open: 파일은 도면함이 연다 · locale/theme/toolbar-placement/settings/simulated-mouse: 화면 설정은 도면함이 정한다
 *   - viewcube-compass: 2D 도면에 방위 큐브는 쓰지 않는다
 *   - annotation(표시 그리기): 그린 것이 서버에 남지 않아 다시 열면 사라진다 — 저장이 생기면 켠다
 */
const TOOLBAR_EXCLUDED = ["open", "locale", "theme", "toolbar-placement", "settings", "simulated-mouse", "viewcube-compass", "annotation"];

/** 검토 묶음으로 확대할 때 묶음 둘레 여백(도곽 긴 변에 대한 비율) — 너무 붙으면 주변 맥락이 안 보인다 */
const CLUSTER_MARGIN = 0.04;

/** 도곽 이름표: 「A-101 · 1층 평면도」. */
export function sheetLabel(s: CaskSheet, i: number): string {
  const number = s.number?.text ?? `${i + 1}`;
  const title = s.drawnTitle?.text ?? s.title?.text;
  return title ? `${number} · ${title}` : number;
}

type Box = [number, number, number, number];

/** 판이 바뀌면 이전 판의 도곽·선택·비교 정보가 한 프레임도 섞이지 않게 한다. */
export default function CaskCadViewer(props: ViewerProps) {
  return <Drawing key={`${props.projectId}/${props.info.versionId}`} {...props} />;
}

/** 이전 엔진과 비어 있는 응답은 원본으로 명시한다. 종류 순서는 캐시 주소의 순서이기도 하다. */
export function separationFor(raw?: CaskSeparation): CaskSeparation | undefined {
  if (raw?.schema !== "cask.separation/1" || !Array.isArray(raw.groups) || !Array.isArray(raw.texts)) return;
  const groups = raw.groups.filter((g) => (g?.count > 0 || g?.hasNested) && CASK_PARTS.includes(g.id));
  if (!groups.length) return;
  const known = new Set(groups.map((g) => g.id));
  const texts = raw.texts.filter((item) => known.has(item?.group) && typeof item.text === "string"
    && Number.isFinite(item.x) && Number.isFinite(item.y));
  return { ...raw, groups, texts };
}

function Drawing({ projectId, info }: ViewerProps) {
  const { t } = useTranslation("viewers");
  const host = useRef<HTMLDivElement>(null);
  const manager = useRef<Manager | null>(null);
  const [catalog, setCatalog] = useState<CaskSheets | null>();
  const sheets = catalog?.sheets ?? [];
  const separation = catalog?.separation;
  const [selection, setSelection] = useState<CaskPart[]>([]);
  const [original, setOriginal] = useState(false);
  const pendingText = useRef<CaskText | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [changes, setChanges] = useState<CaskChanges | null>(null);
  // 비교 보기 — 켜면 칠한 비교 도면(그대로 회색·바뀐 것만 색·검토 묶음 구름)으로 다시 연다
  const [showChanges, setShowChanges] = useState(false);
  // 지금 보는 검토 묶음(이 도곽 안 순번)
  const [cursor, setCursor] = useState(-1);
  const [params, setParams] = useSearchParams();
  const page = Math.min(sheets.length || 1, Math.max(1, Math.floor(Number(params.get("page")) || 1)));
  const parts = !showChanges && !original && selection.length ? selection.join(",") : undefined;

  // 도곽과 정보 목록은 판마다 한 번만 받는다. 원본을 먼저 그리면 잠깐 동안 정보가 섞인다.
  useEffect(() => {
    let alive = true;
    viewersApi.caskSheets(projectId, info.versionId).catch(() => null).then((data) => {
      if (!alive) return;
      const separation = separationFor(data?.separation);
      const hasBody = separation?.groups.some((g) => g.id === "body");
      setSelection(hasBody ? ["body"] : []);
      setOriginal(!hasBody);
      setCatalog(data ? { ...data, separation } : null);
    });
    return () => { alive = false; };
  }, [projectId, info.versionId]);

  // 표시 선택과 비교는 독립된 도면이다. 비교를 닫으면 직전 선택으로 돌아간다.
  useLayoutEffect(() => {
    if (catalog === undefined) return;
    let alive = true;
    const el = host.current;
    if (!el) return;
    setState("loading");
    (async () => {
      const [{ AcApDocManager, AcApSettingManager, AcApI18n, AcEdViewMode }, { AcTrMTextRenderer }, buf] = await Promise.all([
        import("@mlightcad/cad-simple-viewer"),
        import("@mlightcad/three-renderer"),
        showChanges ? viewersApi.bytes(viewersApi.caskCompareDxfUrl(projectId, info.versionId))
          : viewersApi.caskDxf(projectId, info.versionId, parts),
      ]);
      if (!alive) return;
      await AcApDocManager.tryGetInstance()?.destroy();
      if (!alive) return;
      // MLightCAD 의 편집기용 화면(명령줄·방위 큐브·좌표·리본)은 끈다(저장하지 않음). 보는 데 쓰는 도구막대와
      // 레이어·찾기·재기 패널은 켠다 — 전부 꺼 두어 끌어서 이동조차 할 수 없었다(2026-12-15 대표 "뷰어로서 너무 기능이 없어").
      const settings = AcApSettingManager.instance;
      for (const key of HIDDEN_CHROME) settings.set(key, false, { persist: false });
      AcApI18n.setCurrentLocale("ko");
      const m = AcApDocManager.createInstance({
        container: el,
        autoResize: true,
        // 휴대폰 배치는 제 기본 항목을 따로 가져 같은 제외 목록을 한 번 더 준다
        simpleUi: { toolbar: { excludeItems: TOOLBAR_EXCLUDED }, layouts: { phone: { toolbar: { excludeItems: TOOLBAR_EXCLUDED } } } },
        webworkerFileUrls: { mtextRender: MTEXT_WORKER },
        openFileProgressShowBrand: false,
        notificationCenter: false,
      });
      if (!m) throw new Error("viewer");
      manager.current = m;
      // 한국 도면: 없는 글꼴(DotumChe·Gulim 등)·글자는 한국어 사슬(맑은 고딕=Noto Sans KR → whgtxt)로.
      // 글자는 작업자 스레드가 그리므로 렌더러를 거쳐 주 스레드와 작업자 둘 다에 건다
      // (FontManager 에만 걸면 작업자는 기본 중국어 사슬로 그려 실도면 한글이 '?' 로 나온다 — 2026-12-14 실도면 대조)
      await AcTrMTextRenderer.getInstance().setDefaultFonts(FONT_PRESET);
      await m.loadDefaultFonts();
      if (!alive) return;
      const name = info.fileName.replace(/\.[^.]+$/, "") + ".dxf";
      // openDocument 는 첫 장면이 그려지기 전에 끝날 수 있다 — 장면이 준비된 뒤 확대해야 자체 「전체 맞춤」에 덮이지 않는다
      const sceneReady = new Promise<void>((resolve) => {
        const done = () => {
          m.events.initialSceneReady.removeEventListener(done);
          resolve();
        };
        m.events.initialSceneReady.addEventListener(done);
        setTimeout(done, SCENE_WAIT_MS);
      });
      const ok = await m.openDocument(name, buf, {});
      if (ok) {
        await sceneReady;
        await m.curView.waitUntilIdle(SCENE_WAIT_MS);
        // 기본은 「선택」이라 왼쪽 끌기가 선택 상자를 그리고 이동은 가운데 단추뿐이다(노트북 터치패드에는 없다) — 보는 화면이므로 끌어서 이동이 기본
        m.curView.mode = AcEdViewMode.PAN;
      }
      if (!alive) return;
      setState(ok ? "ready" : "failed");
    })().catch(() => alive && setState("failed"));
    return () => {
      alive = false;
      const m = manager.current;
      manager.current = null;
      void m?.destroy();
    };
  }, [projectId, info.versionId, info.fileName, showChanges, parts, catalog]);

  // 직전 판에서 바뀐 곳 — 실패하면 표시만 없다(도면 보기는 그대로)
  useEffect(() => {
    let alive = true;
    viewersApi.caskChanges(projectId, info.versionId).then(
      (c) => alive && setChanges(c),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [projectId, info.versionId]);

  /** 범위 하나로 확대 — 화면 비율에 맞춰 넓혀 세로로 긴 휴대폰에서도 범위 전체가 들어온다 */
  const zoomBox = useCallback(async (box: Box | undefined, margin: number) => {
    const m = manager.current;
    if (!m) return;
    if (!box) {
      m.curView.zoomToFitDrawing();
      return;
    }
    const { AcGeBox2d } = await import("@mlightcad/data-model");
    if (manager.current !== m) return;
    const [x0, y0, x1, y1] = box;
    const el = host.current;
    const aspect = el && el.clientHeight > 0 ? el.clientWidth / el.clientHeight : 1;
    let w = x1 - x0 + margin * 2;
    let h = y1 - y0 + margin * 2;
    if (w / h > aspect) h = w / aspect;
    else w = h * aspect;
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    m.curView.zoomTo(new AcGeBox2d({ x: cx - w / 2, y: cy - h / 2 }, { x: cx + w / 2, y: cy + h / 2 }));
  }, []);

  const current = sheets[page - 1];
  // 확대 여백의 바탕 — 도곽 긴 변, 도곽 없는 도면이면 도면 범위(없으면 묶음 크기로 계산된 여백만)
  const sheetSize = current
    ? Math.max(current.bbox[2] - current.bbox[0], current.bbox[3] - current.bbox[1])
    : (changes?.sheets.find((c) => c.page === page)?.extent ?? 0);
  const zoomSheet = useCallback(
    (s: CaskSheet | undefined) => zoomBox(s?.bbox as Box | undefined, s ? Math.max(s.bbox[2] - s.bbox[0], s.bbox[3] - s.bbox[1]) * SHEET_MARGIN : 0),
    [zoomBox],
  );

  // 도곽이 바뀌면 묶음 순번을 처음으로
  useEffect(() => setCursor(-1), [page]);

  const zoomText = useCallback((item: CaskText) => {
    const { x, y, height } = item;
    const margin = height > 0 ? height * 12 : (current ? current.bbox[2] - current.bbox[0] : 100) * SHEET_MARGIN;
    return zoomBox([x, y, x, y], margin);
  }, [current, zoomBox]);

  // 숨긴 정보의 원문은 먼저 해당 종류를 더해 다시 연 뒤, 그 위치로 확대한다.
  const locate = (item: CaskText) => {
    if (!original && !selection.includes(item.group)) {
      pendingText.current = item;
      setSelection(CASK_PARTS.filter((id) => selection.includes(id) || id === item.group));
    } else void zoomText(item);
  };

  useEffect(() => {
    if (state === "loading") return;
    const item = pendingText.current;
    pendingText.current = null;
    if (state !== "ready") return;
    if (item && (!item.sheetId || item.sheetId === current?.id)) void zoomText(item);
    else void zoomSheet(current);
  }, [state, current, zoomSheet, zoomText]);

  const go = (n: number) => {
    const next = new URLSearchParams(params);
    next.set("page", String(n));
    setParams(next, { replace: true });
  };

  const options = useMemo(() => sheets.map((s, i) => ({ n: i + 1, label: sheetLabel(s, i) })), [sheets]);
  const changedPages = useMemo(() => new Map((changes?.sheets ?? []).map((c) => [c.page, c])), [changes]);
  // 바뀐 곳 개수 = 검토 묶음 수(가까운 변경 여럿을 한 곳으로 센다 — AutoCAD 변경 묶음과 같다)
  const total = useMemo(() => (changes?.sheets ?? []).reduce((n, c) => n + (c.clusters?.length ?? c.marks.length), 0), [changes]);
  // 판 전체 요약 — 도면 장 단위 변경(새 도면·없어진 도면·새로 그림·번호 바뀜·축척 다름). 바뀐 곳 수만으로는 0곳으로 보였다
  const summary = useMemo(() => {
    const list = changes?.sheets ?? [];
    const n = {
      sumNew: list.filter((c) => c.match === "new").length,
      sumRemoved: changes?.removedSheets.length ?? 0,
      sumRedrawn: list.filter((c) => c.redrawn).length,
      sumRenumbered: list.filter((c) => c.renumberedFrom).length,
      sumScale: list.filter((c) => c.comparable === false).length,
    };
    const parts = (Object.keys(n) as (keyof typeof n)[]).filter((k) => n[k] > 0).map((k) => t(`cask.${k}`, { n: n[k] }));
    // 두 판 모두 단위가 없다 — 바뀐 모양은 보이되 길이·수량은 확인이 필요하다는 것을 함께 알린다
    if (changes?.unitsUnknown) parts.push(t("cask.unitsUnknown"));
    const sheetsChanged = list.filter((c) => c.match === "new" || c.redrawn || c.comparable === false || (c.clusters?.length ?? 0) > 0).length + n.sumRemoved;
    // 선 비교를 못 한 도면 — 버튼 숫자가 「0곳」이어도 바뀐 곳이 없다는 뜻이 아님을 버튼에서 바로 알린다
    const unchecked = list.filter((c) => c.shapesSkipped).length;
    return { parts, sheetsChanged, unchecked };
  }, [changes, t]);
  const here = changedPages.get(page);
  const clusters: CaskChangeCluster[] = here?.clusters ?? [];
  const picked = cursor >= 0 ? clusters[cursor] : undefined;
  // 칸이 없는 응답(이전 서버)은 비교 가능으로 본다 — 안내와 표시가 같은 값 하나를 따른다
  const comparable = changes?.comparable !== false;
  // 바뀐 곳이 있는 도곽 번호들 — 다음 바뀐 도곽으로 건너뛴다
  const changedList = useMemo(
    () => (changes?.sheets ?? []).filter((c) => (c.clusters?.length ?? 0) > 0 || c.match === "new").map((c) => c.page),
    [changes],
  );

  // 이전·다음 바뀐 곳 — 이 도곽의 묶음을 다 보면 다음 바뀐 도곽으로(AutoCAD DWG Compare 의 변경 이동)
  const step = (d: number) => {
    if (!clusters.length) {
      const nextPage = d > 0 ? changedList.find((p) => p > page) : [...changedList].reverse().find((p) => p < page);
      if (nextPage) go(nextPage);
      return;
    }
    const next = cursor + d;
    if (next < 0 || next >= clusters.length) {
      const nextPage = d > 0 ? changedList.find((p) => p > page) : [...changedList].reverse().find((p) => p < page);
      if (nextPage) go(nextPage);
      else setCursor(next < 0 ? clusters.length - 1 : 0);
      return;
    }
    setCursor(next);
  };
  useEffect(() => {
    if (showChanges && picked && state === "ready") void zoomBox(picked.bbox, sheetSize * CLUSTER_MARGIN);
  }, [showChanges, picked, state, zoomBox, sheetSize]);

  const describe = (c: CaskChangeCluster) => {
    const parts = (["added", "removed", "changed", "moved", "other"] as const)
      .filter((k) => c.counts[k])
      .map((k) => `${t(`cask.status.${k}`)} ${c.counts[k]}`);
    const texts = c.marks
      .filter((m) => m.kind === "text")
      .slice(0, 3)
      .map((m) => (m.before ? `${m.before} → ${m.label}` : m.label));
    return [parts.join(" · "), texts.length ? `「${texts.join("」 「")}」` : ""].filter(Boolean).join(" — ");
  };

  return (
    <div className="vw cask-vw">
      {catalog !== undefined && (
        <div className="cask-sheetbar" role="group" aria-label={t("cask.sheetbar")}>
          {sheets.length > 0 && (
            <>
              <button type="button" className="small" disabled={page <= 1} onClick={() => go(page - 1)} aria-label={t("cask.prev")}>
                <Icon name="chevronLeft" />
              </button>
              <select value={page} onChange={(e) => go(Number(e.target.value))} aria-label={t("cask.pick")}>
                {options.map((o) => (
                  <option key={o.n} value={o.n}>
                    {t("cask.position", { n: o.n, total: options.length })} · {o.label}
                    {changedPages.get(o.n)?.clusters?.length ? ` · ${t("cask.changedMark")}` : ""}
                  </option>
                ))}
              </select>
              <button type="button" className="small" disabled={page >= sheets.length} onClick={() => go(page + 1)} aria-label={t("cask.next")}>
                <Icon name="chevronRight" />
              </button>
            </>
          )}
          <button type="button" className="small" disabled={state !== "ready"} onClick={() => void zoomSheet(undefined)}>
            <Icon name="fitAll" /> {t("cask.whole")}
          </button>
          {!showChanges && (separation ? (
            <CaskParts key={page} data={separation} sheetId={current?.id} selection={selection} original={original}
              busy={state === "loading"} onOriginal={setOriginal} onLocate={locate}
              onSelect={(chosen) => { setSelection(chosen); setOriginal(false); }} />
          ) : <strong>{t("cask.parts.original")}</strong>)}
          {changes?.base && (
            <button
              type="button"
              className={`small${showChanges ? " active" : ""}`}
              aria-pressed={showChanges}
              disabled={!comparable || state === "loading"}
              onClick={() => { setCursor(-1); setShowChanges((v) => !v); }}
              title={changes.note}
            >
              <Icon name="changes" /> {t("cask.changes")}{" "}
              {!comparable
                ? "—"
                : total > 0 || summary.sheetsChanged === 0
                  ? t("cask.changesCount", { base: changes.base.version, n: total })
                  : t("cask.changesSheets", { base: changes.base.version, n: summary.sheetsChanged })}
              {comparable && summary.unchecked > 0 && ` · ${t("cask.uncheckedCount", { n: summary.unchecked })}`}
            </button>
          )}
        </div>
      )}
      {changes?.base && (showChanges || !comparable) && (
        <div className="cask-changes-bar" role="group" aria-label={t("cask.changes")}>
          <p className="cask-changes-line" role="status">
            {here?.renumberedFrom && comparable && `${t("cask.renumbered", { from: here.renumberedFrom, to: here.number ?? "" })} · `}
            {!comparable
              ? changes.reason === "previousUnreadable"
                ? t("cask.previousUnreadable", { base: changes.base.version })
                : t("cask.changesNotComparable", { base: changes.base.version })
              : here?.match === "new"
                ? t("cask.newSheet", { base: changes.base.version })
                : here?.comparable === false
                  ? t("cask.scaleDiffers", { base: changes.base.version })
                  : here?.redrawn
                    ? t("cask.redrawn", { base: changes.base.version })
                  : picked
                  ? `${t("cask.clusterAt", { n: cursor + 1, total: clusters.length })} · ${describe(picked)}`
                  : clusters.length
                    ? t("cask.changesHere", { n: clusters.length }) + (here?.shapesSkipped ? ` · ${t("cask.shapesSkipped")}` : "")
                    : here?.shapesSkipped
                      ? t("cask.shapesSkipped")
                      : t("cask.changesNone", { base: changes.base.version })}
          </p>
          {comparable && !picked && summary.parts.length > 0 && (
            <p className="cask-changes-line cask-changes-summary">{t("cask.fileSummary", { parts: summary.parts.join(" · ") })}</p>
          )}
          {comparable && (
            <>
              <ul className="cask-legend" aria-label={t("cask.legend")}>
                {(["added", "removed", "changed", "moved"] as const).map((k) => (
                  <li key={k}>
                    <span className={`cask-swatch cask-swatch-${k}`} aria-hidden="true" />
                    {t(`cask.status.${k}`)}
                  </li>
                ))}
                <li>
                  <span className="cask-swatch cask-swatch-cloud" aria-hidden="true" />
                  {t("cask.cloud")}
                </li>
              </ul>
              {(clusters.length > 0 || changedList.length > 0) && (
                <span className="cask-step">
                  <button type="button" className="small" onClick={() => step(-1)} aria-label={t("cask.prevChange")}>
                    <Icon name="chevronLeft" />
                  </button>
                  <span>{clusters.length ? `${cursor >= 0 ? cursor + 1 : "–"} / ${clusters.length}` : "–"}</span>
                  <button type="button" className="small" onClick={() => step(1)} aria-label={t("cask.nextChange")}>
                    <Icon name="chevronRight" />
                  </button>
                </span>
              )}
            </>
          )}
        </div>
      )}
      <div className="vw-body">
        <div ref={host} className="cask-canvas" data-testid="cask-canvas" />
        {state === "loading" && (
          <div className="cask-overlay" role="status">
            <span className="vw-spin" /> {t("cask.loading")}
          </div>
        )}
        {state === "failed" && (
          <div className="cask-overlay" role="alert">
            {parts ? t("cask.parts.failed") : t("cask.failed")}
          </div>
        )}
      </div>
    </div>
  );
}
