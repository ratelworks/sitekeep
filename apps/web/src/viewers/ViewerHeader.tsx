import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { documentsApi } from "../features/documents/api";
import { Icon } from "../shared/ui/Icon";
import { useLoad, useProject } from "../app/context/project";
import { SecurityClassBadge, SecurityWatermark } from "../features/documents/components/SecurityClass";

/**
 * The bar above every document viewer (one URL for all: /open/:versionId, PDFs too; the old /view/… redirects): "← Klasör" back to the folder,
 * the folder path as a breadcrumb, the file name, version badges and the download. `children` are viewer specific
 * extras (the kind badge). One component so both pages behave the same.
 */
export function ViewerHeader({
  fileId,
  fileName,
  folderId,
  version,
  currentVersion,
  versionId,
  canDownload,
  children,
}: {
  fileId: string;
  fileName: string;
  folderId: string;
  version: number;
  currentVersion: number;
  versionId: string;
  canDownload: boolean;
  children?: ReactNode;
}) {
  const { t } = useTranslation(["viewers", "common"]);
  const project = useProject();
  // The path is a courtesy: without it (no access, offline) the bar still works.
  const { data: folder } = useLoad(() => documentsApi.folder(project.id, folderId).catch(() => null), [project.id, folderId]);
  const path = folder?.path ?? [];
  // Versions of the file for the version selector (the badge alone when they cannot be loaded).
  const { data: file } = useLoad(() => documentsApi.file(project.id, fileId).catch(() => null), [project.id, fileId]);
  const navigate = useNavigate();
  const { search } = useLocation();
  const bar = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  useEffect(() => {
    const on = () => setFull(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);
  /** Full screen for the whole viewer (bar, tools and drawing), not only the canvas. */
  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else {
      const root = bar.current?.closest(".vw") ?? document.documentElement;
      void root.requestFullscreen?.().catch(() => undefined);
    }
  };
  /** Another version of the same file, in the same viewer (the rendition and the page kept; a markup link is not). */
  const openVersion = (id: string) => {
    const q = new URLSearchParams(search);
    q.delete("markup");
    const rest = q.toString();
    navigate(`/projects/${project.id}/open/${id}${rest ? `?${rest}` : ""}`);
  };
  const versions = file?.versions ?? [];
  return (
    <div className="vw-bar" data-testid="viewer-bar" ref={bar}>
      <Link className="btn small" to={`/projects/${project.id}/files/${folderId}?file=${fileId}`} title={t("open.bar.backHint")}>
        <Icon name="chevronLeft" /> {t("open.bar.actions.folder")}
      </Link>
      <div className="vw-crumb-title">
        {path.length > 0 && (
          <nav className="vw-crumbs small muted" aria-label={t("open.bar.breadcrumb")}>
            {path.map((f, i) => (
              <span key={f.id}>
                {i > 0 && <span className="sep"> / </span>}
                <Link to={`/projects/${project.id}/files/${f.id}`}>{f.name}</Link>
              </span>
            ))}
          </nav>
        )}
        <span className="vw-title" title={fileName}>
          {fileName}
        </span>
      </div>
      {versions.length > 1 ? (
        <select
          className="small vw-version"
          value={versionId}
          onChange={(e) => openVersion(e.target.value)}
          aria-label={t("open.bar.version")}
          data-testid="viewer-version"
        >
          {versions.map((v) => (
            <option key={v.id} value={v.id}>
              {v.version === currentVersion ? t("open.bar.currentVersion", { version: v.version }) : `V${v.version}`}
            </option>
          ))}
        </select>
      ) : (
        <span className="badge">V{version}</span>
      )}
      {version !== currentVersion && <span className="badge warn">{t("open.badges.oldVersion")}</span>}
      {/* ISO 19650-5 (#279): the class, and its watermark over the whole viewer when it asks for one. */}
      <SecurityClassBadge item={file} always />
      <SecurityWatermark text={file?.watermark} />
      {children}
      <div className="spacer" />
      {document.fullscreenEnabled !== false && (
        <button
          type="button"
          className="small"
          onClick={toggleFull}
          aria-pressed={full}
          title={full ? t("open.bar.exitFullScreen") : t("open.bar.fullScreen")}
          aria-label={full ? t("open.bar.exitFullScreen") : t("open.bar.fullScreen")}
          data-testid="viewer-fullscreen"
        >
          <Icon name={full ? "fullscreenExit" : "fullscreen"} />
        </button>
      )}
      {canDownload && (
        <a className="btn small" href={documentsApi.downloadUrl(project.id, versionId)}>
          {t("common:actions.download")}
        </a>
      )}
    </div>
  );
}
