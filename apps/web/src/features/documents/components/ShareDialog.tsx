import { Icon } from "../../../shared/ui/Icon";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { formatDate } from "../../../shared/api/api";
import { shareApi, type CreatedShare, type ShareLinkDto, type SharingSettingsDto } from "../../../shared/api/api-share";
import { Dialog } from "../../../shared/ui/Dialog";
import { LoadingSpinner } from "../../../shared/ui/LoadingIndicator";
import { useSecurityClasses } from "./SecurityClass";

type Mode = "members" | "external" | "recipients";

export interface ShareFile {
  id: string;
  name: string;
  folderId: string;
  /** The version a link opens: the current one. */
  versionId: string;
  /** Security class (ISO 19650-5, #279). */
  securityClass?: string;
  securityClassName?: string;
}

const DAYS = [1, 7, 14, 30, 90];

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Share files: a link for project members (the usual address, they need access as ever), an external link
 * (random address, expiry, optional password) and an external transmittal (one link per recipient with its own
 * "seen" and "downloaded" status). The list below shows the links already made for these files.
 */
export function ShareDialog({
  projectId,
  files,
  initialMode = "external",
  onClose,
}: {
  projectId: string;
  files: ShareFile[];
  initialMode?: Mode;
  onClose(): void;
}) {
  const { t } = useTranslation(["documents", "common"]);
  const [settings, setSettings] = useState<SharingSettingsDto | null>(null);
  const [mode, setMode] = useState<Mode>(initialMode);
  // Files whose security class limits sharing (#279): the server refuses a link unless the caller's role is allowed.
  const classes = useSecurityClasses(projectId);
  const restricted = files.filter((f) => classes?.find((c) => c.code === f.securityClass)?.restrictShare);
  const [title, setTitle] = useState(files.length === 1 ? files[0]!.name : t("share.defaultTitle", { count: files.length }));
  const [message, setMessage] = useState("");
  const [days, setDays] = useState(7);
  const [password, setPassword] = useState("");
  const [recipients, setRecipients] = useState([{ name: "", email: "" }]);
  const [sendMail, setSendMail] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ result: CreatedShare; password: boolean } | null>(null);
  const [links, setLinks] = useState<ShareLinkDto[] | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  // Works transmittal records that already hold these files: the external send is filed under one (#207).
  const [records, setRecords] = useState<{ id: string; number: string; title: string }[]>([]);
  const [workId, setWorkId] = useState("");
  useEffect(() => {
    shareApi.transmittalRecords(projectId, files.map((f) => f.versionId)).then(
      (list) => {
        setRecords(list);
        if (list.length === 1) setWorkId(list[0]!.id);
      },
      () => setRecords([]),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  const versionIds = new Set(files.map((f) => f.versionId));
  const loadLinks = () =>
    shareApi.list(projectId).then(
      (all) => setLinks(all.filter((l) => l.items.some((i) => versionIds.has(i.versionId)))),
      () => setLinks([]),
    );

  useEffect(() => {
    shareApi.settings().then(
      (s) => {
        setSettings(s);
        if (!s.active) setMode("members");
        setDays((d) => Math.min(d, s.maxDays));
      },
      () => setSettings({ externalLinksEnabled: false, maxDays: 90, active: false }),
    );
    void loadLinks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  const memberLinks = files.map((f) => `${window.location.origin}/projects/${projectId}/files/${f.folderId}?file=${f.id}`);
  const active = !!settings?.active;
  const dayOptions = DAYS.filter((d) => d <= (settings?.maxDays ?? 90));
  const validRecipients = recipients.filter((r) => r.name.trim());
  const emailsOk = validRecipients.every((r) => !r.email.trim() || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email.trim()));
  const passwordOk = !password || password.length >= 8;

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const result = await shareApi.create(projectId, {
        versionIds: files.map((f) => f.versionId),
        title: title.trim(),
        message: message.trim() || undefined,
        expiresInDays: days,
        password: password || undefined,
        ...(mode === "recipients"
          ? { recipients: validRecipients.map((r) => ({ name: r.name.trim(), email: r.email.trim() || undefined })), sendMail, ...(workId ? { workId } : {}) }
          : {}),
      });
      setCreated({ result, password: !!password });
      void loadLinks();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function revoke(l: ShareLinkDto) {
    setError(null);
    try {
      await shareApi.revoke(projectId, l.id);
      await loadLinks();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function doCopy(id: string, text: string) {
    if (await copy(text)) {
      setCopied(id);
      setTimeout(() => setCopied((c) => (c === id ? null : c)), 2000);
    }
  }

  const statusLabel = (l: ShareLinkDto) => t(`share.status.${l.status}`);

  return (
    <Dialog title={t("share.title", { count: files.length })} onClose={onClose} wide>
      <div className="row wrap share-tabs" role="tablist">
        {(["members", "external", "recipients"] as const).map((m) => (
          <button
            key={m}
            role="tab"
            aria-selected={mode === m}
            className={mode === m ? "primary" : undefined}
            disabled={m !== "members" && !active}
            data-testid={`share-tab-${m}`}
            onClick={() => {
              setMode(m);
              setCreated(null);
              setError(null);
            }}
          >
            {t(`share.tabs.${m}`)}
          </button>
        ))}
      </div>
      {settings && !active && (
        <p className="notice small" data-testid="share-disabled">
          {t("share.disabledNotice")}
        </p>
      )}

      {mode !== "members" && restricted.length > 0 && (
        <p className="notice small" data-testid="share-class-warning">
          {t("securityClass.shareWarning", { names: restricted.map((f) => f.name).join(", "), class: [...new Set(restricted.map((f) => f.securityClassName ?? f.securityClass))].join(", ") })}
        </p>
      )}

      {mode === "members" && (
        <div>
          <p className="muted small">{t("share.membersHint")}</p>
          {files.map((f, i) => (
            <div key={f.id} className="row share-link-row">
              <span className="mono share-link-name" title={f.name}>
                {f.name}
              </span>
              <button className="small" data-testid="share-copy-member" onClick={() => void doCopy(f.id, memberLinks[i]!)}>
                {copied === f.id ? t("share.copied") : t("common:actions.copy")}
              </button>
            </div>
          ))}
          {files.length > 1 && (
            <button className="small" onClick={() => void doCopy("all", memberLinks.join("\n"))}>
              {copied === "all" ? t("share.copied") : t("share.copyAll")}
            </button>
          )}
        </div>
      )}

      {mode !== "members" && !created && (
        <div className="stack">
          <p className="muted small">{mode === "external" ? t("share.externalHint") : t("share.recipientsHint")}</p>
          <label htmlFor="share-title">{t("share.fields.title")}</label>
          <input id="share-title" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
          {mode === "recipients" && (
            <div data-testid="share-recipients">
              <label>{t("share.fields.recipients")}</label>
              {recipients.map((r, i) => (
                <div key={i} className="row share-recipient">
                  <input
                    value={r.name}
                    placeholder={t("share.fields.recipientName")}
                    aria-label={t("share.fields.recipientName")}
                    onChange={(e) => setRecipients((rs) => rs.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                  />
                  <input
                    type="email"
                    value={r.email}
                    placeholder={t("share.fields.recipientEmail")}
                    aria-label={t("share.fields.recipientEmail")}
                    onChange={(e) => setRecipients((rs) => rs.map((x, j) => (j === i ? { ...x, email: e.target.value } : x)))}
                  />
                  {recipients.length > 1 && (
                    <button className="ghost small" aria-label={t("common:actions.remove")} onClick={() => setRecipients((rs) => rs.filter((_, j) => j !== i))}>
                      <Icon name="close" />
                    </button>
                  )}
                </div>
              ))}
              {recipients.length < 50 && (
                <button className="small" onClick={() => setRecipients((rs) => [...rs, { name: "", email: "" }])}>
                  {t("share.addRecipient")}
                </button>
              )}
              <label className="row" style={{ marginTop: 8 }}>
                <input type="checkbox" style={{ width: "auto" }} checked={sendMail} onChange={(e) => setSendMail(e.target.checked)} /> {t("share.sendMail")}
              </label>
              {records.length > 0 && (
                <div style={{ marginTop: 8 }}>
                  <label htmlFor="share-record">{t("share.fields.record")}</label>
                  <select id="share-record" value={workId} onChange={(e) => setWorkId(e.target.value)} data-testid="share-record">
                    <option value="">{t("share.noRecord")}</option>
                    {records.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.number} · {r.title}
                      </option>
                    ))}
                  </select>
                  <div className="muted small">{t("share.recordHint")}</div>
                </div>
              )}
            </div>
          )}
          <div className="row wrap">
            <div>
              <label htmlFor="share-days">{t("share.fields.expires")}</label>
              <select id="share-days" value={days} onChange={(e) => setDays(Number(e.target.value))}>
                {dayOptions.map((d) => (
                  <option key={d} value={d}>
                    {t("share.days", { count: d })}
                  </option>
                ))}
              </select>
            </div>
            <div style={{ flex: 1, minWidth: 180 }}>
              <label htmlFor="share-password">{t("share.fields.password")}</label>
              <input
                id="share-password"
                type="text"
                autoComplete="off"
                value={password}
                placeholder={t("share.passwordPlaceholder")}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
          </div>
          {!passwordOk && <p className="error small">{t("share.passwordShort")}</p>}
          <label htmlFor="share-message">{t("share.fields.message")}</label>
          <textarea id="share-message" rows={2} maxLength={2000} value={message} onChange={(e) => setMessage(e.target.value)} />
          {error && <p className="error">{error}</p>}
          <div className="dialog-actions">
            <button onClick={onClose}>{t("common:actions.cancel")}</button>
            <button
              className="primary"
              data-testid="share-create"
              disabled={busy || !title.trim() || !passwordOk || (mode === "recipients" && (!validRecipients.length || !emailsOk))}
              onClick={() => void create()}
            >
              {busy ? <LoadingSpinner className="small" /> : mode === "external" ? t("share.createLink") : t("share.createTransmittal", { count: validRecipients.length })}
            </button>
          </div>
        </div>
      )}

      {mode !== "members" && created && (
        <div data-testid="share-created">
          <p>{t("share.createdUntil", { date: formatDate(created.result.expiresAt) })}</p>
          {created.password && <p className="notice small">{t("share.passwordSeparately")}</p>}
          {created.result.links.map((l) => (
            <div key={l.id} className="row share-link-row">
              <span className="share-link-name">{l.recipientName ?? t("share.anyoneWithLink")}</span>
              {l.mailed && <span className="badge ok">{t("share.mailed")}</span>}
              <input readOnly value={l.url} aria-label={l.url} onFocus={(e) => e.currentTarget.select()} data-testid="share-url" />
              <button className="small" onClick={() => void doCopy(l.id, l.url)}>
                {copied === l.id ? t("share.copied") : t("common:actions.copy")}
              </button>
            </div>
          ))}
          <p className="muted small">{t("share.onceNote")}</p>
          <div className="dialog-actions">
            <button onClick={() => setCreated(null)}>{t("share.another")}</button>
            <button className="primary" onClick={onClose}>
              {t("common:actions.close")}
            </button>
          </div>
        </div>
      )}

      {links && links.length > 0 && (
        <div style={{ marginTop: 16 }} data-testid="share-links">
          <h3>{t("share.existing")}</h3>
          <div className="share-table-wrap">
            <table className="phone-cards">
              <thead>
                <tr>
                  <th>{t("share.columns.recipient")}</th>
                  <th>{t("share.columns.status")}</th>
                  <th>{t("share.columns.expires")}</th>
                  <th>{t("share.columns.seen")}</th>
                  <th>{t("share.columns.downloaded")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {links.map((l) => (
                  <tr key={l.id}>
                    <td className="pc-title">
                      {l.recipientName ?? l.title}
                      {l.recipientEmail && <div className="muted small">{l.recipientEmail}</div>}
                      {l.work && (
                        <div className="small">
                          <Link to={`/projects/${projectId}/works/${l.work.id}`} data-testid="share-record-link">
                            {l.work.number}
                          </Link>
                        </div>
                      )}
                      {l.hasPassword && <span className="badge" title={t("share.passwordProtected")}>{t("share.passwordBadge")}</span>}
                    </td>
                    <td data-label={t("share.columns.status")}>
                      <span className={`badge ${l.status === "active" ? "ok" : "warn"}`}>{statusLabel(l)}</span>
                    </td>
                    <td data-label={t("share.columns.expires")}>{formatDate(l.expiresAt)}</td>
                    <td data-label={t("share.columns.seen")} data-testid="share-seen">
                      {l.seenCount ? t("share.seenAt", { date: formatDate(l.lastSeenAt!), count: l.seenCount }) : <span className="muted">{t("share.notSeen")}</span>}
                    </td>
                    <td data-label={t("share.columns.downloaded")} data-testid="share-downloaded">
                      {l.downloadCount ? t("share.downloadedAt", { date: formatDate(l.lastDownloadAt!), count: l.downloadCount }) : <span className="muted">{t("share.notDownloaded")}</span>}
                    </td>
                    <td>
                      {l.status === "active" && (
                        <button className="small danger" data-testid="share-revoke" onClick={() => void revoke(l)}>
                          {t("share.revoke")}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {error && mode === "members" && <p className="error">{error}</p>}
    </Dialog>
  );
}
