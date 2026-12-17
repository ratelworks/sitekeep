import { FileTypeIcon } from "../../shared/ui/Icon";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { SecurityClassBadge } from "./components/SecurityClass";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import {
  viewerFor,
  viewerLabel,
  viewerPath,
  type EffectiveAttributeDto,
  type FileDto,
  type FolderDto,
} from "@sitekeep/shared";
import { useLabel } from "../../i18n";
import { Icon } from "../../shared/ui/Icon";

/** Editable description shared by file and folder rows. */
export function DescriptionCell({
  value,
  canEdit,
  onSave,
}: {
  value: string | null;
  canEdit: boolean;
  onSave(description: string | null): Promise<void>;
}) {
  const { t } = useTranslation(["documents", "common"]);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null | undefined>(undefined);
  useEffect(() => setPending(undefined), [value]);
  const shown = pending !== undefined ? pending : value;
  const cancelled = useRef(false);

  async function save() {
    const next = draft.trim() || null;
    setEditing(false);
    if (cancelled.current || next === (shown || null)) return;
    setPending(next);
    setError(null);
    try {
      await onSave(next);
    } catch (e) {
      setPending(undefined);
      setError((e as Error).message);
    }
  }

  if (editing)
    return (
      <div className="desc-edit">
        <input
          autoFocus
          value={draft}
          maxLength={500}
          placeholder={t("description.placeholder")}
          aria-label={t("common:fields.description")}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => void save()}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") {
              cancelled.current = true;
              e.currentTarget.blur();
            }
          }}
        />
      </div>
    );

  return (
    <div className={`desc-cell${canEdit ? " editable" : ""}`}>
      <span
        className={error ? "desc-text error" : shown ? "desc-text" : "desc-text muted"}
        title={error ? t("description.errors.saveFailedWith", { error }) : (shown ?? undefined)}
      >
        {error ? t("description.errors.saveFailed") : shown || (canEdit ? "" : "—")}
      </span>
      {canEdit && (
        <button
          type="button"
          className="ghost icon-button desc-pen"
          title={t("description.edit")}
          aria-label={t("description.edit")}
          onClick={() => {
            setDraft(shown ?? "");
            setError(null);
            cancelled.current = false;
            setEditing(true);
          }}
        >
          <Icon name="pen" size={14} />
        </button>
      )}
    </div>
  );
}

export function FolderRow({
  folder,
  shown,
  defs,
  checked,
  onToggle,
  onOpen,
  canEdit,
  onSaveDescription,
}: {
  folder: FolderDto;
  /** Whether a column of the list is switched on. */
  shown(key: string): boolean;
  defs: EffectiveAttributeDto[];
  checked: boolean;
  onToggle(): void;
  onOpen(): void;
  canEdit: boolean;
  onSaveDescription(description: string | null): Promise<void>;
}) {
  const { t } = useTranslation(["documents", "common"]);
  const label = useLabel();
  // The columns between version and status hold nothing for a folder: one cell spans the ones that are on.
  const blank = [...defs.map((d) => `attr:${d.id}`), "size", "user", "date", "approval"].filter(shown).length;
  return (
    <tr className="clickable" data-tour-folder-id={folder.id} onClick={onOpen}>
      <td className="sticky-col sticky-check" onClick={(e) => e.stopPropagation()}>
        <input type="checkbox" style={{ width: "auto" }} aria-label={t("selectItem", { name: folder.name })} checked={checked} onChange={onToggle} />
      </td>
      <td className="sticky-col sticky-name">
        <span className="name-cell">
          <span className="name-icon">
            <Icon name="folder" size={18} />
          </span>
          <span className="name-text">{folder.name}</span>
        </span>
      </td>
      {shown("description") && (
        <td onClick={(e) => e.stopPropagation()}>
          <DescriptionCell value={folder.description ?? null} canEdit={canEdit} onSave={onSaveDescription} />
        </td>
      )}
      {shown("version") && <td className="muted">--</td>}
      {blank > 0 && <td colSpan={blank} />}
      {shown("status") && (
        <td>
          {folder.state && <span className="badge info">{folder.stateLabel ?? label("folderState", folder.state)}</span>}{" "}
          <SecurityClassBadge item={folder} />
        </td>
      )}
    </tr>
  );
}

/** Second header row: browser-side name and attribute filters. */
export function FilterRow({
  defs,
  filters,
  onChange,
  shown = () => true,
}: {
  defs: EffectiveAttributeDto[];
  filters: Record<string, string>;
  onChange(f: Record<string, string>): void;
  shown?(key: string): boolean;
}) {
  const { t } = useTranslation(["documents", "common"]);
  const set = (k: string, v: string) => onChange({ ...filters, [k]: v });
  const cell = (key: string, child: ReactNode = null) => (
    <th
      key={key}
      className={`filter-cell${key === "check" ? " sticky-col sticky-check" : key === "name" ? " sticky-col sticky-name" : ""}`}
    >
      {child}
    </th>
  );
  return (
    <tr>
      {cell("check")}
      {cell("name", <input placeholder={t("filters.nameContains")} value={filters.__name ?? ""} onChange={(e) => set("__name", e.target.value)} />)}
      {shown("description") &&
        cell(
          "description",
          <input placeholder={t("filters.descriptionContains")} value={filters.__description ?? ""} onChange={(e) => set("__description", e.target.value)} />,
        )}
      {shown("version") && cell("version")}
      {defs.filter((d) => shown(`attr:${d.id}`)).map((d) =>
        cell(
          d.id,
          d.type === "list" ? (
            <select value={filters[d.name] ?? ""} onChange={(e) => set(d.name, e.target.value)}>
              <option value="">{t("common:status.all")}</option>
              {d.options.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          ) : (
            <input placeholder={t("filters.contains")} value={filters[d.name] ?? ""} onChange={(e) => set(d.name, e.target.value)} />
          ),
        ),
      )}
      {shown("size") && cell("size")}
      {shown("user") && cell("user")}
      {shown("date") && cell("date")}
      {shown("approval") && cell("approval")}
      {shown("status") &&
        cell(
          "clear",
          Object.values(filters).some(Boolean) ? (
            <button className="small ghost" onClick={() => onChange({})}>
              {t("common:actions.clear")}
            </button>
          ) : null,
        )}
    </tr>
  );
}

/** Phone equivalent of the table's filter row. */
export function PhoneFilters({
  defs,
  filters,
  onChange,
}: {
  defs: EffectiveAttributeDto[];
  filters: Record<string, string>;
  onChange(f: Record<string, string>): void;
}) {
  const { t } = useTranslation(["documents", "common"]);
  const set = (k: string, v: string) => onChange({ ...filters, [k]: v });
  return (
    <div className="docs-phone-filters">
      <label>
        {t("common:fields.name")}
        <input placeholder={t("filters.nameContains")} value={filters.__name ?? ""} onChange={(e) => set("__name", e.target.value)} />
      </label>
      {defs.map((d) => (
        <label key={d.id}>
          {d.name}
          {d.type === "list" ? (
            <select value={filters[d.name] ?? ""} onChange={(e) => set(d.name, e.target.value)}>
              <option value="">{t("common:status.all")}</option>
              {d.options.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>
          ) : (
            <input placeholder={t("filters.contains")} value={filters[d.name] ?? ""} onChange={(e) => set(d.name, e.target.value)} />
          )}
        </label>
      ))}
      {Object.values(filters).some(Boolean) && (
        <button className="small ghost" onClick={() => onChange({})}>
          {t("common:actions.clear")}
        </button>
      )}
    </div>
  );
}

/**
 * Conversion status of a file. `showOpen` (phone cards): a non-model file shows an "Aç" link; the desktop
 * table keeps the Durum column for status only and offers "Aç" in the row menu.
 */
export function DerivativeBadge({ file, projectId, showOpen = true }: { file: FileDto; projectId: string; showOpen?: boolean }) {
  const { t, i18n } = useTranslation(["documents", "common"]);
  const status = file.latest.derivativeStatus;
  const kind = viewerFor(file.name).kind;
  if (kind !== "ifc" && kind !== "none" && !showOpen) return null;
  if (kind !== "ifc" && kind !== "none")
    return (
      <Link
        to={viewerPath(projectId, file.name, file.latest.id)}
        onClick={(e) => e.stopPropagation()}
        className="badge info"
        title={t("derivative.openAs", { kind: viewerLabel(kind, i18n.language) })}
      >
        {t("common:actions.open")}
      </Link>
    );
  if (status === "none") return null;
  if (status === "ready")
    return (
      <Link
        to={`/projects/${projectId}/viewer?v=${file.latest.id}`}
        onClick={(e) => e.stopPropagation()}
        className="badge ok"
        title={t("derivative.actions.openModel")}
        data-tour="open-model"
        data-tour-version={file.latest.id}
      >
        {showOpen ? t("derivative.actions.openModel") : t("derivative.status.ready")}
      </Link>
    );
  if (status === "failed")
    return (
      <span className="badge danger" title={file.latest.derivativeError ?? ""}>
        {t("derivative.status.failed")}
      </span>
    );
  return <span className="badge warn">{t("derivative.status.processing")}</span>;
}

/** CASK: 파일 종류는 그림 대신 확장자 꼬리표(가이드 U-31·U-32 — 이모지 금지). */
export function iconFor(ext: string): ReactNode {
  return <FileTypeIcon ext={ext} />;
}
