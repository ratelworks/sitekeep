import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ApiError, request } from "../../../shared/api/client";

const POLL_MS = 2000;
type Drawing = { name: string; latest: { id: string }; id: string };
type Props = { pid: string; files: Drawing[]; checked: Set<string> };

/** 목록에 보이는 최신 판만 제시한다. 시작할 때 선택한 판을 고정한다. */
export function SiteReview({ pid, files, checked }: Props) {
  const { t } = useTranslation("documents");
  const [list, setList] = useState<Drawing[] | null>(null);
  const [ids, setIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [view, setView] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  useEffect(() => { if (list) dialog.current?.showModal(); }, [list]);

  function open() {
    const rows = files.filter((f) => /\.(dwg|dxf)$/i.test(f.name));
    setIds(rows.filter((f) => checked.has("file:" + f.id)).map((f) => f.latest.id));
    setList(rows);
    setError("");
    setView("");
    setBusy(false);
  }
  function close() {
    active.current?.abort();
    dialog.current?.close();
    setList(null);
    setView("");
  }
  async function start() {
    if (busy || !ids.length) return;
    setBusy(true);
    setError("");
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    const path = "/projects/" + pid + "/cask/site";
    try {
      const { id } = await request<{ id: string }>("POST", path, { versions: ids }, signal);
      const job = path + "/" + encodeURIComponent(id);
      while (!signal.aborted) {
        const { state } = await request<{ state: string }>("GET", job, undefined, signal);
        if (signal.aborted) return;
        if (state === "ready") {
          setView("/api/v1" + job + "/view");
          return;
        }
        if (state !== "running") throw new Error();
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      }
    } catch (err) {
      if (!signal.aborted) setError(err instanceof ApiError && err.status === 409 ? t("bim.busy") :
        err instanceof ApiError && err.status === 403 ? t("bim.denied") : t("bim.failed"));
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  return <>
    <button type="button" onClick={open} data-testid="open-site-bim">{t("bim.title")}</button>
    {list && createPortal(
      <dialog ref={dialog} className={"site-review" + (view ? " viewing" : "")} aria-label={t("bim.title")} onCancel={close}>
        <header><strong>{t("bim.title")}</strong><button type="button" onClick={close}>{t("bim.close")}</button></header>
        {view ? <iframe title={t("bim.title")} sandbox="allow-scripts" src={view} /> :
          <section>
            <p role="status">{busy ? t("bim.pending") : list.length ? t("bim.choose") : t("bim.empty")}</p>
            {list.length > 0 && <>
              <div className="site-sources">
                {list.map(({ name, latest: { id } }) => (
                  <label key={id}><input type="checkbox" checked={ids.includes(id)} disabled={busy}
                    onChange={(e) => setIds(e.target.checked ? [...ids, id] : ids.filter((v) => v !== id))} />{name}</label>
                ))}
              </div>
              {error && <p role="alert">{error}</p>}
              <button className="primary" disabled={busy || !ids.length} onClick={() => void start()}>{t("bim.start", { count: ids.length })}</button>
            </>}
          </section>}
      </dialog>, document.body)}
  </>;
}
