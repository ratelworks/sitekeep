/**
 * A DWG / DXF file in a pane of the review page (#207): the CASK drawing viewer of /open/:vid
 * (viewers/cask/CaskCadViewer.tsx) inside the pane. It reads the version's preview info, so it needs
 * view rights on the file; without them, or on an install without the CASK engine, the pane says so
 * and links to the full viewer.
 */
import { lazy, Suspense, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import type { VersionPreviewDto } from "@sitekeep/shared";
import { viewersApi } from "../../../shared/api/api-viewers";
import "../../../viewers/viewers.css";

const CaskCadViewer = lazy(() => import("../../../viewers/cask/CaskCadViewer"));

// CASK 뷰어(MLightCAD)는 한 페이지에 하나뿐이다 — 두 칸이 모두 도면이면 먼저 연 칸만 그리고, 다른 칸은 새 창 안내.
// 그린 칸이 닫히면 기다리던 칸이 이어받는다.
let paneOwner: object | null = null;
const waiting: { token: object; take: () => void }[] = [];

export function claimPane(token: object, take: () => void): () => void {
  if (!paneOwner) {
    paneOwner = token;
    take();
  } else waiting.push({ token, take });
  return () => {
    const i = waiting.findIndex((w) => w.token === token);
    if (i >= 0) waiting.splice(i, 1);
    if (paneOwner !== token) return;
    paneOwner = null;
    const next = waiting.shift();
    if (next) {
      paneOwner = next.token;
      next.take();
    }
  };
}

export default function ReviewCadPane({ projectId, versionId }: { projectId: string; versionId: string }) {
  const { t } = useTranslation(["reviews", "viewers"]);
  const [info, setInfo] = useState<VersionPreviewDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [token] = useState(() => ({}));
  const [mine, setMine] = useState(false);
  useEffect(() => claimPane(token, () => setMine(true)), [token]);

  useEffect(() => {
    let alive = true;
    viewersApi.preview(projectId, versionId).then(
      (d) => alive && setInfo(d),
      (e: Error) => alive && setError(e.message),
    );
    return () => {
      alive = false;
    };
  }, [projectId, versionId]);

  const openLink = (
    <Link className="small" to={`/projects/${projectId}/open/${versionId}`} target="_blank" rel="noopener">
      {t("reviews:workspace.openViewer")}
    </Link>
  );

  if (error || (info && !info.caskEngine)) {
    return (
      <div className="review-ws-cad-note">
        <p className="muted small">{error ?? t("reviews:workspace.cadUnavailable")}</p>
        {openLink}
      </div>
    );
  }
  if (info && !mine) {
    return (
      <div className="review-ws-cad-note">
        <p className="muted small">{t("reviews:workspace.cadOnePane")}</p>
        {openLink}
      </div>
    );
  }
  if (!info) {
    return (
      <div className="review-ws-cad-note">
        <p className="muted small">
          <span className="vw-spin" />
          {t("viewers:open.loading")}
        </p>
        {openLink}
      </div>
    );
  }
  return (
    <div className="review-ws-cad" data-testid="review-cad">
      <div className="row" style={{ justifyContent: "flex-end" }}>
        {openLink}
      </div>
      <Suspense fallback={<div className="vw-center muted">{t("viewers:open.loading")}</div>}>
        <CaskCadViewer projectId={projectId} info={info} onRequest={() => undefined} />
      </Suspense>
    </div>
  );
}
