/**
 * Köprüler (#207 P3, docs/features/PROJECT_BRIDGES.md): folders and issues shared read-only between projects.
 * Members see what other projects share into this one; administrators of both projects share and revoke.
 */
import { Icon } from "../../shared/ui/Icon";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { BridgeDto, BridgeFileDto, BridgeIssueDto, BridgeKind } from "@sitekeep/shared";
import { ApiError } from "../../shared/api/api";
import { del, get, post } from "../../shared/api/client";
import { formatDate, formatSize } from "../../shared/lib/format";
import { useLoad, useProject } from "../../app/context/project";
import { useLabel } from "../../i18n";
import { useAsk } from "../../shared/ui/Ask";
import { LoadingIndicator } from "../../shared/ui/LoadingIndicator";

type Overview = { outgoing: BridgeDto[]; incoming: BridgeDto[]; canManage: boolean };

export function BridgesPage() {
  const { t } = useTranslation(["projects", "common"]);
  const project = useProject();
  const { confirm } = useAsk();
  const { data, error, reload } = useLoad(() => get<Overview>(`/projects/${project.id}/bridges`), [project.id]);
  const [msg, setMsg] = useState<string | null>(null);
  const off = error && /404|bulunamadı|not found/i.test(error);

  async function revoke(b: BridgeDto) {
    const ok = await confirm({ title: t("bridges.revoke.title"), message: t("bridges.revoke.message", { label: b.label, project: b.targetProject.code }), confirmLabel: t("bridges.revoke.action"), danger: true });
    if (!ok) return;
    try {
      await del(`/projects/${project.id}/bridges/${b.id}`);
      reload();
    } catch (e) {
      setMsg((e as Error).message);
    }
  }

  return (
    <div className="page stack" data-testid="bridges-page">
      <h1 style={{ margin: 0 }}>{t("bridges.title")}</h1>
      <p className="muted small" style={{ margin: 0 }}>
        {t("bridges.help")}
      </p>
      {off && <div className="notice">{t("bridges.off")}</div>}
      {error && !off && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {msg && (
        <p className="error" role="alert">
          {msg}
        </p>
      )}
      {!data && !error && <LoadingIndicator compact />}
      {data && (
        <>
          <section className="card stack" aria-labelledby="bridges-in">
            <h2 id="bridges-in" style={{ margin: 0 }}>
              {t("bridges.incoming")}
            </h2>
            {data.incoming.length === 0 && <p className="muted">{t("bridges.noIncoming")}</p>}
            {data.incoming.map((b) => (
              <IncomingBridge key={b.id} bridge={b} />
            ))}
          </section>
          {data.canManage && (
            <section className="card stack" aria-labelledby="bridges-out">
              <h2 id="bridges-out" style={{ margin: 0 }}>
                {t("bridges.outgoing")}
              </h2>
              <NewBridge onCreated={reload} />
              <ul className="bridge-list">
                {data.outgoing.map((b) => (
                  <li key={b.id} data-testid={`bridge-out-${b.id}`}>
                    <span>
                      <strong>{b.label}</strong> → {b.targetProject.code} · {b.targetProject.name}
                      <span className="muted small"> · {t(`bridges.kinds.${b.kind}`)} · {b.createdByName} · {formatDate(b.createdAt)}</span>
                    </span>
                    {b.revokedAt ? (
                      <span className="badge">{t("bridges.revoked", { at: formatDate(b.revokedAt) })}</span>
                    ) : (
                      <button className="small danger" onClick={() => void revoke(b)} aria-label={t("bridges.revoke.label", { label: b.label })}>
                        {t("bridges.revoke.action")}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}

function IncomingBridge({ bridge }: { bridge: BridgeDto }) {
  const { t } = useTranslation(["projects", "common"]);
  const label = useLabel();
  const project = useProject();
  const [open, setOpen] = useState(false);
  const [files, setFiles] = useState<BridgeFileDto[] | null>(null);
  const [issue, setIssue] = useState<BridgeIssueDto | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    const url = `/projects/${project.id}/bridges/${bridge.id}/${bridge.kind === "folder" ? "files" : "issue"}`;
    get<BridgeFileDto[] | BridgeIssueDto>(url).then(
      (r) => {
        if (!alive) return;
        if (bridge.kind === "folder") setFiles(r as BridgeFileDto[]);
        else setIssue(r as BridgeIssueDto);
      },
      (e: unknown) => alive && setError(e instanceof ApiError ? e.message : String(e)),
    );
    return () => {
      alive = false;
    };
  }, [open, project.id, bridge.id, bridge.kind]);

  return (
    <div className="bridge-in" data-testid={`bridge-in-${bridge.id}`}>
      <button type="button" className="ghost" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <Icon name={open ? "chevronDown" : "chevronRight"} /> <strong>{bridge.label}</strong>{" "}
        <span className="muted small">
          · {t("bridges.from", { project: `${bridge.sourceProject.code} · ${bridge.sourceProject.name}` })} · {t(`bridges.kinds.${bridge.kind}`)}
        </span>
      </button>
      <span className="badge" style={{ marginLeft: 6 }}>
        {t("bridges.readOnly")}
      </span>
      {open && error && <p className="error small">{error}</p>}
      {open && bridge.kind === "folder" && !files && !error && <LoadingIndicator compact />}
      {open && files && (
        <table className="data-table phone-cards">
          <thead>
            <tr>
              <th>{t("bridges.columns.name")}</th>
              <th>{t("bridges.columns.path")}</th>
              <th>{t("bridges.columns.version")}</th>
              <th>{t("bridges.columns.size")}</th>
              <th aria-label={t("bridges.columns.download")} />
            </tr>
          </thead>
          <tbody>
            {files.map((f) => (
              <tr key={f.fileId}>
                <td className="pc-title">{f.name}</td>
                <td data-label={t("bridges.columns.path")}>{f.path || "—"}</td>
                <td data-label={t("bridges.columns.version")}>
                  V{f.version}
                  {f.revision ? ` · ${f.revision}` : ""}
                </td>
                <td data-label={t("bridges.columns.size")}>{formatSize(f.size)}</td>
                <td className="pc-actions">
                  <a className="btn small" href={`/api/v1/projects/${project.id}/bridges/${bridge.id}/files/${f.fileId}/download`} download aria-label={t("bridges.downloadOf", { name: f.name })}>
                    {t("bridges.columns.download")}
                  </a>
                </td>
              </tr>
            ))}
            {files.length === 0 && (
              <tr>
                <td colSpan={5} className="empty-cell">
                  {t("bridges.noFiles")}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}
      {open && issue && (
        <div className="bridge-issue">
          <p style={{ margin: "4px 0" }}>
            <strong>
              #{issue.number} {issue.title}
            </strong>{" "}
            <span className="muted small">
              · {label("issueStatus", issue.status)} · {label("issuePriority", issue.priority)}
              {issue.dueDate ? ` · ${formatDate(issue.dueDate)}` : ""}
            </span>
          </p>
          {issue.description && <p style={{ whiteSpace: "pre-wrap" }}>{issue.description}</p>}
          <ul className="bridge-comments">
            {issue.comments.map((c, i) => (
              <li key={i}>
                <span className="muted small">
                  {c.author} · {formatDate(c.createdAt)}
                </span>
                <div>{c.body}</div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function NewBridge({ onCreated }: { onCreated(): void }) {
  const { t } = useTranslation(["projects", "common"]);
  const project = useProject();
  const [targets, setTargets] = useState<{ id: string; code: string; name: string }[]>([]);
  const [sources, setSources] = useState<{ folders: { id: string; path: string }[]; issues: { id: string; number: number; title: string }[] } | null>(null);
  const [kind, setKind] = useState<BridgeKind>("folder");
  const [target, setTarget] = useState("");
  const [source, setSource] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    get<typeof targets>(`/projects/${project.id}/bridges/targets`).then((r) => alive && setTargets(r), () => undefined);
    get<NonNullable<typeof sources>>(`/projects/${project.id}/bridges/sources`).then((r) => alive && setSources(r), () => undefined);
    return () => {
      alive = false;
    };
  }, [project.id]);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      await post(`/projects/${project.id}/bridges`, { targetProjectId: target, kind, sourceId: source });
      setSource("");
      onCreated();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="bridge-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (target && source && !busy) void create();
      }}
    >
      <div>
        <label htmlFor="bridge-kind">{t("bridges.fields.kind")}</label>
        <select
          id="bridge-kind"
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as BridgeKind);
            setSource("");
          }}
        >
          <option value="folder">{t("bridges.kinds.folder")}</option>
          <option value="issue">{t("bridges.kinds.issue")}</option>
        </select>
      </div>
      <div>
        <label htmlFor="bridge-source">{t("bridges.fields.source")}</label>
        <select id="bridge-source" value={source} onChange={(e) => setSource(e.target.value)}>
          <option value="">{t("bridges.choose")}</option>
          {kind === "folder"
            ? sources?.folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.path}
                </option>
              ))
            : sources?.issues.map((i) => (
                <option key={i.id} value={i.id}>
                  #{i.number} {i.title}
                </option>
              ))}
        </select>
      </div>
      <div>
        <label htmlFor="bridge-target">{t("bridges.fields.target")}</label>
        <select id="bridge-target" value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="">{targets.length ? t("bridges.choose") : t("bridges.noTargets")}</option>
          {targets.map((p) => (
            <option key={p.id} value={p.id}>
              {p.code} · {p.name}
            </option>
          ))}
        </select>
      </div>
      <div className="bridge-form-actions">
        <button className="primary" disabled={!target || !source || busy}>
          {t("bridges.share")}
        </button>
      </div>
      {error && (
        <p className="error bridge-form-wide" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
