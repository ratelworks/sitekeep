/**
 * Varlıklar (#207 P3, docs/features/ASSETS.md): the project's assets register — list with search and status
 * filter, a form for create / edit (location, model element, documents), delete with confirmation, CSV export.
 */
import { Icon } from "../../shared/ui/Icon";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { ASSET_STATUSES, type AssetDto, type AssetInput, type AssetStatus, type LocationDto, type SearchResultDto } from "@sitekeep/shared";
import { api } from "../../shared/api/api";
import { del, get, patch, post } from "../../shared/api/client";
import { formatDay } from "../../shared/lib/format";
import { useLoad, useProject } from "../../app/context/project";
import { useAsk } from "../../shared/ui/Ask";
import { Dialog } from "../../shared/ui/Dialog";
import { LoadingIndicator } from "../../shared/ui/LoadingIndicator";

const assetsApi = {
  list: (pid: string) => get<AssetDto[]>(`/projects/${pid}/assets`),
  create: (pid: string, body: AssetInput) => post<AssetDto>(`/projects/${pid}/assets`, body),
  update: (pid: string, id: string, body: Partial<AssetInput>) => patch<AssetDto>(`/projects/${pid}/assets/${id}`, body),
  remove: (pid: string, id: string) => del<{ ok: boolean }>(`/projects/${pid}/assets/${id}`),
  csvUrl: (pid: string) => `/api/v1/projects/${pid}/assets.csv`,
};

export function AssetsPage() {
  const { t } = useTranslation(["projects", "common"]);
  const project = useProject();
  const { confirm } = useAsk();
  const { data: rows, error, reload } = useLoad(() => assetsApi.list(project.id), [project.id]);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<AssetStatus | "">("");
  const [editing, setEditing] = useState<AssetDto | "new" | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const shown = useMemo(() => {
    const needle = q.trim().toLocaleLowerCase("tr");
    return (rows ?? []).filter(
      (r) =>
        (!status || r.status === status) &&
        (!needle || [r.code, r.name, r.category, r.locationName, r.manufacturer, r.serialNo].some((v) => v?.toLocaleLowerCase("tr").includes(needle))),
    );
  }, [rows, q, status]);

  async function remove(a: AssetDto) {
    const ok = await confirm({ title: t("assets.delete.title"), message: t("assets.delete.message", { code: a.code, name: a.name }), confirmLabel: t("assets.delete.action"), danger: true });
    if (!ok) return;
    try {
      await assetsApi.remove(project.id, a.id);
      reload();
    } catch (e) {
      setMsg((e as Error).message);
    }
  }

  return (
    <div className="page stack" data-testid="assets-page">
      <div className="row wrap page-head">
        <h1 style={{ margin: 0 }}>{t("assets.title")}</h1>
        <div className="spacer" />
        <a className="btn" href={assetsApi.csvUrl(project.id)} download data-testid="assets-export">
          {t("assets.export")}
        </a>
        <button className="primary" onClick={() => setEditing("new")}>
          {t("assets.new")}
        </button>
      </div>
      <p className="muted small" style={{ margin: 0 }}>
        {t("assets.help")}
      </p>
      <div className="row wrap filters">
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("assets.search")} aria-label={t("assets.search")} />
        <select value={status} onChange={(e) => setStatus(e.target.value as AssetStatus | "")} aria-label={t("assets.fields.status")} style={{ width: "auto" }}>
          <option value="">{t("assets.allStatuses")}</option>
          {ASSET_STATUSES.map((s) => (
            <option key={s} value={s}>
              {t(`assets.status.${s}`)}
            </option>
          ))}
        </select>
      </div>
      {(error || msg) && (
        <p className="error" role="alert">
          {msg ?? error}
        </p>
      )}
      {!rows && !error && <LoadingIndicator compact />}
      {rows && rows.length === 0 && (
        <div className="card muted">
          {t("assets.empty")}{" "}
          <button className="small primary" onClick={() => setEditing("new")}>
            {t("assets.new")}
          </button>
        </div>
      )}
      {rows && rows.length > 0 && (
        <table className="data-table phone-cards">
          <thead>
            <tr>
              <th>{t("assets.fields.code")}</th>
              <th>{t("assets.fields.name")}</th>
              <th>{t("assets.fields.category")}</th>
              <th>{t("assets.fields.location")}</th>
              <th>{t("assets.fields.status")}</th>
              <th>{t("assets.fields.warrantyUntil")}</th>
              <th aria-label={t("assets.actions")} />
            </tr>
          </thead>
          <tbody>
            {shown.map((a) => (
              <tr key={a.id} data-testid={`asset-${a.code}`}>
                <td className="pc-title">
                  <strong>{a.code}</strong>
                </td>
                <td data-label={t("assets.fields.name")}>
                  {a.name}
                  {a.modelGuid && (
                    <div className="small">
                      <Link to={`/projects/${project.id}/viewer?select=${encodeURIComponent(a.modelGuid)}`}>{t("assets.showInModel")}</Link>
                    </div>
                  )}
                  {a.documents.length > 0 && <div className="muted small">{t("assets.documentsCount", { count: a.documents.length })}</div>}
                </td>
                <td data-label={t("assets.fields.category")}>{a.category ?? "—"}</td>
                <td data-label={t("assets.fields.location")}>{a.locationName ?? "—"}</td>
                <td data-label={t("assets.fields.status")}>
                  <span className="status">{t(`assets.status.${a.status}`)}</span>
                </td>
                <td data-label={t("assets.fields.warrantyUntil")}>{a.warrantyUntil ? formatDay(a.warrantyUntil) : "—"}</td>
                <td className="pc-actions">
                  <button className="small" onClick={() => setEditing(a)} aria-label={t("assets.editOf", { code: a.code })}>
                    {a.canEdit ? t("common:actions.edit") : t("common:actions.open")}
                  </button>
                  {a.canEdit && (
                    <button className="small danger" onClick={() => void remove(a)} aria-label={t("assets.deleteOf", { code: a.code })}>
                      {t("assets.delete.action")}
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {shown.length === 0 && (
              <tr>
                <td colSpan={7} className="empty-cell">
                  {t("assets.noMatch")}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}
      {editing && (
        <AssetDialog
          asset={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            reload();
          }}
        />
      )}
    </div>
  );
}

function AssetDialog({ asset, onClose, onSaved }: { asset: AssetDto | null; onClose(): void; onSaved(): void }) {
  const { t } = useTranslation(["projects", "common"]);
  const project = useProject();
  const readOnly = !!asset && !asset.canEdit;
  const [form, setForm] = useState({
    code: asset?.code ?? "",
    name: asset?.name ?? "",
    category: asset?.category ?? "",
    status: (asset?.status ?? "planned") as AssetStatus,
    locationId: asset?.locationId ?? "",
    modelGuid: asset?.modelGuid ?? "",
    manufacturer: asset?.manufacturer ?? "",
    modelNo: asset?.modelNo ?? "",
    serialNo: asset?.serialNo ?? "",
    installedOn: asset?.installedOn ?? "",
    warrantyUntil: asset?.warrantyUntil ?? "",
    notes: asset?.notes ?? "",
  });
  const [docs, setDocs] = useState<{ fileId: string; name: string }[]>(asset?.documents ?? []);
  const [locations, setLocations] = useState<LocationDto[]>([]);
  const [docQuery, setDocQuery] = useState("");
  const [hits, setHits] = useState<{ fileId: string; name: string; path: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.locations(project.id).then(setLocations, () => setLocations([]));
  }, [project.id]);
  useEffect(() => {
    const q = docQuery.trim();
    if (q.length < 2) return setHits([]);
    const timer = setTimeout(() => {
      get<SearchResultDto>(`/projects/${project.id}/search?q=${encodeURIComponent(q)}&limit=10`).then(
        (r) => setHits(r.results.map((h) => ({ fileId: h.id, name: h.name, path: h.folderPath }))),
        () => setHits([]),
      );
    }, 250);
    return () => clearTimeout(timer);
  }, [docQuery, project.id]);

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function save() {
    setBusy(true);
    setError(null);
    const body: AssetInput = {
      code: form.code.trim(),
      name: form.name.trim(),
      category: form.category || null,
      status: form.status,
      locationId: form.locationId || null,
      modelGuid: form.modelGuid.trim() || null,
      manufacturer: form.manufacturer || null,
      modelNo: form.modelNo || null,
      serialNo: form.serialNo || null,
      installedOn: form.installedOn || null,
      warrantyUntil: form.warrantyUntil || null,
      notes: form.notes || null,
      documentFileIds: docs.map((d) => d.fileId),
    };
    try {
      if (asset) await assetsApi.update(project.id, asset.id, body);
      else await assetsApi.create(project.id, body);
      onSaved();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  const field = (k: keyof typeof form, label: string, props: Record<string, unknown> = {}) => (
    <div>
      <label htmlFor={`asset-${k}`}>{label}</label>
      <input id={`asset-${k}`} value={form[k]} onChange={set(k)} disabled={readOnly} {...props} />
    </div>
  );

  return (
    <Dialog title={asset ? t("assets.dialog.edit", { code: asset.code }) : t("assets.dialog.new")} onClose={onClose} wide>
      <form
        className="asset-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!readOnly && form.code.trim() && form.name.trim()) void save();
        }}
      >
        {field("code", t("assets.fields.code"), { required: true, maxLength: 60, autoFocus: !asset })}
        {field("name", t("assets.fields.name"), { required: true, maxLength: 200 })}
        {field("category", t("assets.fields.category"), { maxLength: 120 })}
        <div>
          <label htmlFor="asset-status">{t("assets.fields.status")}</label>
          <select id="asset-status" value={form.status} onChange={set("status")} disabled={readOnly}>
            {ASSET_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`assets.status.${s}`)}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="asset-locationId">{t("assets.fields.location")}</label>
          <select id="asset-locationId" value={form.locationId} onChange={set("locationId")} disabled={readOnly}>
            <option value="">—</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.code ? `${l.code} · ` : ""}
                {l.name}
              </option>
            ))}
          </select>
        </div>
        {field("modelGuid", t("assets.fields.modelGuid"), { maxLength: 22, placeholder: "2O2Fr$t4X7Zf8NOew3FLOH" })}
        {field("manufacturer", t("assets.fields.manufacturer"))}
        {field("modelNo", t("assets.fields.modelNo"))}
        {field("serialNo", t("assets.fields.serialNo"))}
        {field("installedOn", t("assets.fields.installedOn"), { type: "date" })}
        {field("warrantyUntil", t("assets.fields.warrantyUntil"), { type: "date" })}
        <div className="asset-form-wide">
          <label htmlFor="asset-notes">{t("assets.fields.notes")}</label>
          <textarea id="asset-notes" value={form.notes} onChange={set("notes")} disabled={readOnly} maxLength={4000} rows={3} />
        </div>
        <div className="asset-form-wide">
          <span className="small" style={{ fontWeight: 600 }}>{t("assets.fields.documents")}</span>
          <ul className="asset-docs">
            {docs.map((d) => (
              <li key={d.fileId}>
                <span>{d.name}</span>
                {!readOnly && (
                  <button type="button" className="ghost small" aria-label={t("assets.removeDoc", { name: d.name })} onClick={() => setDocs((l) => l.filter((x) => x.fileId !== d.fileId))}>
                    <Icon name="close" />
                  </button>
                )}
              </li>
            ))}
            {docs.length === 0 && <li className="muted small">{t("assets.noDocs")}</li>}
          </ul>
          {!readOnly && (
            <>
              <input type="search" value={docQuery} onChange={(e) => setDocQuery(e.target.value)} placeholder={t("assets.docSearch")} aria-label={t("assets.docSearch")} />
              {hits.length > 0 && (
                <ul className="asset-doc-hits">
                  {hits
                    .filter((h) => !docs.some((d) => d.fileId === h.fileId))
                    .map((h) => (
                      <li key={h.fileId}>
                        <button
                          type="button"
                          className="ghost small"
                          onClick={() => {
                            setDocs((l) => [...l, { fileId: h.fileId, name: h.name }]);
                            setDocQuery("");
                          }}
                        >
                          + {h.name} <span className="muted">· {h.path}</span>
                        </button>
                      </li>
                    ))}
                </ul>
              )}
            </>
          )}
        </div>
        {error && (
          <p className="error asset-form-wide" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions asset-form-wide">
          <button type="button" onClick={onClose}>
            {readOnly ? t("common:actions.close") : t("common:actions.cancel")}
          </button>
          {!readOnly && (
            <button type="submit" className="primary" disabled={busy || !form.code.trim() || !form.name.trim()}>
              {t("common:actions.save")}
            </button>
          )}
        </div>
      </form>
    </Dialog>
  );
}
