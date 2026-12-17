/**
 * Clash list beside the 3D view (#207 P2): the open clashes of the test (`?ct=`) grouped as on the results
 * page; choosing one sets `?clash=` and the viewer isolates and frames it. Coordinate module only (the host
 * mounts it when the viewer clash capability is there).
 */
import { Icon } from "../../../shared/ui/Icon";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ClashDto, ClashResultsDto } from "@sitekeep/shared";
import { api } from "../../../shared/api/api";
import { useProject } from "../../../app/context/project";
import { formatNumber } from "../../../shared/lib/format";

const OPEN = new Set(["new", "active"]);

export function ClashList({ testId, activeId, onPick, onClose }: { testId: string; activeId: string | null; onPick(id: string): void; onClose(): void }) {
  const { t } = useTranslation("coordination");
  const project = useProject();
  const [data, setData] = useState<ClashResultsDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [all, setAll] = useState(false);

  useEffect(() => {
    let alive = true;
    api.clashResults(project.id, testId).then(
      (r) => alive && setData(r),
      (e: Error) => alive && setError(e.message),
    );
    return () => {
      alive = false;
    };
  }, [project.id, testId]);

  const groups = useMemo(() => {
    if (!data) return [];
    const byId = new Map(data.clashes.map((c) => [c.id, c]));
    const used = new Set<string>();
    const out: { id: string; title: string; clashes: ClashDto[] }[] = data.groups.map((g) => {
      const list = g.clashIds.map((id) => byId.get(id)).filter((c): c is ClashDto => !!c && (all || OPEN.has(c.status)));
      list.forEach((c) => used.add(c.id));
      return { id: g.id, title: g.title, clashes: list };
    });
    const rest = data.clashes.filter((c) => !used.has(c.id) && (all || OPEN.has(c.status)));
    if (rest.length) out.push({ id: "-", title: t("clashList.ungrouped"), clashes: rest });
    return out.filter((g) => g.clashes.length);
  }, [data, all, t]);

  const label = (c: ClashDto) => `${c.a.name ?? c.a.ifcClass.replace(/^Ifc/i, "")} × ${c.b.name ?? c.b.ifcClass.replace(/^Ifc/i, "")}`;

  return (
    <section className="viewer-clash-list" aria-label={t("clashList.title")} data-testid="viewer-clash-list">
      <div className="row">
        <strong>{t("clashList.title")}</strong>
        <div className="spacer" />
        <button type="button" className="ghost small" aria-label={t("clashList.close")} title={t("clashList.close")} onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      {data && <div className="muted small">{data.test.name}</div>}
      <label className="row small">
        <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
        {t("clashList.showClosed")}
      </label>
      {error && (
        <p className="error small" role="alert">
          {error}
        </p>
      )}
      {data && groups.length === 0 && <p className="muted small">{t("clashList.empty")}</p>}
      {groups.map((g) => (
        <div key={g.id} className="viewer-clash-group">
          <div className="muted small">
            {g.title} ({g.clashes.length})
          </div>
          <ul>
            {g.clashes.map((c) => (
              <li key={c.id}>
                <button type="button" className={`viewer-clash-item${c.id === activeId ? " active" : ""}`} aria-current={c.id === activeId ? "true" : undefined} onClick={() => onPick(c.id)}>
                  <span>{label(c)}</span>
                  <span className="muted small">
                    {t(`clashList.status.${c.status}`)} · {formatNumber(Math.abs(c.distance), { minimumFractionDigits: 2, maximumFractionDigits: 2 })} m
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}
