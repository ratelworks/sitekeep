/**
 * Issue fields shared by the new-issue dialog and the detail panel: root cause, assigned firm and
 * role, watchers, the project's custom fields and photos (camera on the phone).
 */
import { Icon } from "../../../shared/ui/Icon";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CompanyDto, IssueDto, IssueFieldValue, MemberDto, ProjectDto, ProjectRoleDto } from "@sitekeep/shared";
import { api } from "../../../shared/api/api";
import { DecimalInput } from "../../../shared/ui/DecimalInput";
import { parseDecimal } from "../../../shared/lib/decimal";

export type CustomValues = Record<string, IssueFieldValue>;

/** Shrinks a camera picture to at most 1600 px and returns a JPEG data URL. */
export async function shrinkImage(file: File, maxSide = 1600, quality = 0.82): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("image"));
      el.src = url;
    });
    const k = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * k));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * k));
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", quality);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * The project's custom fields as inputs; `onChange` gets the whole value map. A required field is
 * marked; an inactive field is left out of a new issue and shown read-only where an issue still has
 * a value for it.
 */
export function CustomFieldInputs({
  fields,
  values,
  onChange,
  disabled,
  isNew,
}: {
  fields: NonNullable<ProjectDto["issueFields"]>;
  values: CustomValues;
  onChange(v: CustomValues): void;
  disabled?: boolean;
  isNew?: boolean;
}) {
  const { t } = useTranslation("coordination");
  const shown = fields.filter((f) => f.active !== false || (!isNew && values[f.name] != null && values[f.name] !== ""));
  if (!shown.length) return null;
  const set = (name: string, v: IssueFieldValue) => onChange({ ...values, [name]: v });
  return (
    <>
      {shown.map((f, n) => {
        const id = `issue-cf-${n}`;
        const raw = values[f.name];
        const off = disabled || f.active === false;
        const label = (
          <>
            {f.name}
            {f.required && f.active !== false && <span aria-hidden="true"> *</span>}
            {f.active === false && <span className="muted small"> ({t("issueFieldSettings.inactive")})</span>}
          </>
        );
        if (f.type === "checkbox")
          return (
            <label key={f.name} className="row" style={{ gap: 6 }}>
              <input id={id} type="checkbox" disabled={off} checked={raw === true} onChange={(e) => set(f.name, e.target.checked)} />
              <span>{label}</span>
            </label>
          );
        return (
          <div key={f.name}>
            <label htmlFor={id}>{label}</label>
            {f.type === "list" ? (
              <select id={id} disabled={off} required={f.required && !off} value={raw == null ? "" : String(raw)} onChange={(e) => set(f.name, e.target.value || null)}>
                <option value="">—</option>
                {/* A value no longer among the options stays visible. */}
                {raw != null && raw !== "" && !f.options?.includes(String(raw)) && <option value={String(raw)}>{String(raw)}</option>}
                {f.options?.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            ) : f.type === "number" ? (
              <DecimalInput id={id} disabled={off} required={f.required && !off} value={typeof raw === "number" ? raw : typeof raw === "string" && raw ? parseDecimal(raw) : null} onChange={(v) => set(f.name, v)} />
            ) : (
              <input
                id={id}
                disabled={off}
                required={f.required && !off}
                type={f.type === "date" ? "date" : "text"}
                maxLength={1000}
                value={raw == null ? "" : String(raw)}
                onChange={(e) => set(f.name, e.target.value === "" ? null : e.target.value)}
              />
            )}
          </div>
        );
      })}
    </>
  );
}

/** Firm and role pickers (assigned party besides the person). */
export function AssignedParty({
  companies,
  roles,
  companyId,
  roleId,
  onCompany,
  onRole,
  disabled,
}: {
  companies: CompanyDto[] | null | undefined;
  roles: ProjectRoleDto[] | null | undefined;
  companyId: string;
  roleId: string;
  onCompany(v: string): void;
  onRole(v: string): void;
  disabled?: boolean;
}) {
  const { t } = useTranslation(["coordination"]);
  return (
    <div className="row wrap">
      <div style={{ flex: "1 1 160px", minWidth: 0 }}>
        <label htmlFor="issue-firm">{t("issueFields.firm")}</label>
        <select id="issue-firm" disabled={disabled} value={companyId} onChange={(e) => onCompany(e.target.value)}>
          <option value="">—</option>
          {companies?.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
      </div>
      <div style={{ flex: "1 1 160px", minWidth: 0 }}>
        <label htmlFor="issue-role">{t("issueFields.role")}</label>
        <select id="issue-role" disabled={disabled} value={roleId} onChange={(e) => onRole(e.target.value)}>
          <option value="">—</option>
          {roles?.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

/** Watchers: chips with a remove button and a select to add a project member. */
export function WatcherPicker({
  members,
  value,
  onChange,
  disabled,
}: {
  members: MemberDto[] | null | undefined;
  value: string[];
  onChange(v: string[]): void;
  disabled?: boolean;
}) {
  const { t } = useTranslation(["coordination"]);
  return (
    <div>
      <label htmlFor="issue-watchers">{t("issueFields.watchers")}</label>
      <div className="row wrap" style={{ gap: 6 }}>
        {value.map((id) => {
          const name = members?.find((m) => m.userId === id)?.name ?? "?";
          return (
            <span key={id} className="badge" data-testid="issue-watcher">
              {name}{" "}
              {!disabled && (
                <button type="button" className="ghost small" aria-label={t("issueFields.removeWatcher", { name })} onClick={() => onChange(value.filter((x) => x !== id))}>
                  <Icon name="close" />
                </button>
              )}
            </span>
          );
        })}
        {!disabled && (
          <select id="issue-watchers" style={{ width: 180 }} value="" onChange={(e) => e.target.value && onChange([...value, e.target.value])}>
            <option value="">{t("issueFields.addWatcher")}</option>
            {members
              ?.filter((m) => !value.includes(m.userId))
              .map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.name}
                </option>
              ))}
          </select>
        )}
      </div>
    </div>
  );
}

/** A camera / gallery button; picked images are shrunk and handed over as JPEG data URLs. */
export function PhotoButton({ onPick, disabled }: { onPick(dataUrls: string[]): void; disabled?: boolean }) {
  const { t } = useTranslation(["coordination"]);
  const ref = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <input
        ref={ref}
        type="file"
        accept="image/*"
        capture="environment"
        multiple
        hidden
        data-testid="issue-photo-input"
        onChange={async (e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          setError(null);
          try {
            onPick(await Promise.all(files.map((f) => shrinkImage(f))));
          } catch {
            setError(t("issueFields.photoFailed"));
          }
        }}
      />
      <button type="button" className="small" disabled={disabled} onClick={() => ref.current?.click()}>
        {t("issueFields.addPhoto")}
      </button>
      {error && <span className="error small">{error}</span>}
    </>
  );
}

/** Photos of a saved issue with add and remove. */
export function IssuePhotos({ projectId, issue, canEdit, canRemove }: { projectId: string; issue: IssueDto; canEdit: boolean; canRemove(createdBy: string | null): boolean }) {
  const { t } = useTranslation(["coordination", "common"]);
  const [photos, setPhotos] = useState<import("@sitekeep/shared").IssuePhotoDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.issuePhotos(projectId, issue.id).then(setPhotos, () => setPhotos([]));
  }, [projectId, issue.id]);
  return (
    <div style={{ marginTop: 8 }}>
      <label>{t("issueFields.photos")}</label>
      <div className="row wrap" style={{ gap: 6 }}>
        {photos?.map((p) => (
          <span key={p.id} style={{ position: "relative" }}>
            <a href={api.issuePhotoUrl(projectId, issue.id, p.id)} target="_blank" rel="noreferrer">
              <img src={api.issuePhotoUrl(projectId, issue.id, p.id)} alt={t("issueFields.photo")} style={{ height: 72, borderRadius: 6, border: "1px solid var(--border)" }} />
            </a>
            {canRemove(p.createdBy) && (
              <button
                type="button"
                className="ghost small"
                aria-label={t("issueFields.removePhoto")}
                style={{ position: "absolute", top: 0, right: 0 }}
                onClick={async () => {
                  try {
                    await api.deleteIssuePhoto(projectId, issue.id, p.id);
                    setPhotos((cur) => (cur ?? []).filter((x) => x.id !== p.id));
                  } catch (e) {
                    setError((e as Error).message);
                  }
                }}
              >
                <Icon name="close" />
              </button>
            )}
          </span>
        ))}
        {canEdit && (
          <PhotoButton
            onPick={async (urls) => {
              setError(null);
              try {
                for (const u of urls) {
                  const p = await api.addIssuePhoto(projectId, issue.id, u);
                  setPhotos((cur) => [...(cur ?? []), p]);
                }
              } catch (e) {
                setError((e as Error).message);
              }
            }}
          />
        )}
      </div>
      {error && <p className="error small">{error}</p>}
    </div>
  );
}
