/**
 * 2D/3D split view of the model viewer (#207 P2): a drawing (PDF, DXF, DWG) next to the 3D model. The drawing
 * opens in the project's own document viewer in embedded mode (`?embed=1`: no menus), so markup, pages and
 * layers behave as on the Dokümanlar page. Only drawings in folders the user can see are offered.
 */
import { Icon } from "../../../shared/ui/Icon";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ModelVersion } from "../../../shared/api/api";
import { useProject } from "../../../app/context/project";
import { viewerSavedApi } from "../viewer-saved/api";

export function SplitDrawing({ versionId, onPick, onClose }: { versionId: string | null; onPick(id: string | null): void; onClose(): void }) {
  const { t } = useTranslation("coordination");
  const project = useProject();
  const [drawings, setDrawings] = useState<ModelVersion[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    viewerSavedApi.drawings(project.id).then(
      (list) => alive && setDrawings(list.sort((a, b) => a.fileName.localeCompare(b.fileName, "tr"))),
      (e: Error) => alive && setError(e.message),
    );
    return () => {
      alive = false;
    };
  }, [project.id]);

  const current = drawings?.find((d) => d.id === versionId);
  const pdf = current?.fileName.toLowerCase().endsWith(".pdf");
  const src = current ? `/projects/${project.id}/${pdf ? "view" : "open"}/${current.id}?embed=1` : null;

  return (
    <section className="viewer-split" aria-label={t("split.label")} data-testid="viewer-split">
      <div className="viewer-split-head">
        <select aria-label={t("split.pick")} value={versionId ?? ""} onChange={(e) => onPick(e.target.value || null)}>
          <option value="">{drawings ? t("split.choose") : t("split.loading")}</option>
          {drawings?.map((d) => (
            <option key={d.id} value={d.id}>
              {d.fileName} · V{d.version}
            </option>
          ))}
        </select>
        <button type="button" className="ghost small" aria-label={t("split.close")} title={t("split.close")} onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      {error && (
        <p className="error small" role="alert">
          {error}
        </p>
      )}
      {drawings && drawings.length === 0 && <p className="muted small viewer-split-empty">{t("split.none")}</p>}
      {src ? (
        <iframe key={src} className="viewer-split-frame" src={src} title={t("split.frameTitle", { name: current!.fileName })} />
      ) : (
        drawings && drawings.length > 0 && <p className="muted small viewer-split-empty">{t("split.hint")}</p>
      )}
    </section>
  );
}
