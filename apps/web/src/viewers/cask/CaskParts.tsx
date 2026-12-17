import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CASK_PARTS, type CaskPart, type CaskSeparation, type CaskText } from "@sitekeep/shared";
import { formatNumber } from "../../shared/lib/format";

/** 파일 전체의 글자를 동시에 DOM에 넣지 않는다. */
const PAGE_SIZE = 40;

interface PartsProps {
  data: CaskSeparation;
  sheetId?: string;
  selection: CaskPart[];
  original: boolean;
  busy: boolean;
  onSelect(parts: CaskPart[]): void;
  onOriginal(original: boolean): void;
  onLocate(text: CaskText): void;
}

function Panel({ title, close, children }: { title: string; close(): void; children: ReactNode }) {
  const { t } = useTranslation("viewers");
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const previous = document.activeElement;
    const el = ref.current!;
    el.showModal();
    return () => {
      el.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog ref={ref} className="cask-panel" aria-labelledby={id} onCancel={close}>
      <header>
        <h2 id={id}>{title}</h2>
        <button type="button" onClick={close}>{t("cask.parts.close")}</button>
      </header>
      {children}
    </dialog>
  );
}

/** 도곽 밖의 글은 현재 장의 정보와 섞지 않는다. 도곽을 못 찾은 파일도 원문을 볼 수 있다. */
export function sheetTexts(texts: CaskText[], sheetId?: string, outside = false) {
  if (sheetId === undefined) return texts;
  return texts.filter((item) => item.sheetId === (outside ? null : sheetId));
}

function TextList({ data, sheetId, onLocate }: Pick<PartsProps, "data" | "sheetId" | "onLocate">) {
  const { t } = useTranslation("viewers");
  const [outside, setOutside] = useState(false);
  const [group, setGroup] = useState("");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const scope = useMemo(() => sheetTexts(data.texts, sheetId, outside), [data, sheetId, outside]);
  const available = useMemo(() => new Set(scope.map((item) => item.group)), [scope]);
  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return scope.filter((item) => (!group || group === item.group) && (!needle || item.text.toLowerCase().includes(needle)));
  }, [scope, group, query]);
  const visible = matches.slice(0, limit);
  return (
    <>
      <div className="cask-search">
        {sheetId === undefined ? <strong>{t("cask.parts.file")}</strong> :
          <select aria-label={t("cask.sheetbar")} value={outside ? "outside" : "current"} onChange={(e) => {
            setOutside(e.target.value === "outside");
            setGroup("");
            setLimit(PAGE_SIZE);
          }}>
            <option value="current">{t("cask.parts.current")}</option>
            <option value="outside">{t("cask.parts.outside")}</option>
          </select>}
        <select aria-label={t("cask.parts.choose")} value={group} onChange={(e) => { setGroup(e.target.value); setLimit(PAGE_SIZE); }}>
          <option value="">{t("cask.parts.all")}</option>
          {CASK_PARTS.filter((id) => available.has(id)).map((id) =>
            <option key={id} value={id}>{t(`cask.parts.${id}`)}</option>)}
        </select>
      </div>
      <label className="cask-search-field">
        {t("cask.parts.search")}
        <input type="search" value={query} onChange={(e) => { setQuery(e.target.value); setLimit(PAGE_SIZE); }} />
      </label>
      <p role="status">{matches.length ? t("cask.parts.found", { n: matches.length }) : t("cask.parts.empty")}</p>
      {visible.some((item) => item.group === "law") && <p>{t("cask.parts.lawHint")}</p>}
      <ul className="cask-texts">
        {visible.map((item, i) => (
          <li key={i}>
            <button type="button" onClick={() => onLocate(item)}>
              <strong>{t(`cask.parts.${item.group}`)}</strong>
              <span>{item.text}</span>
            </button>
          </li>
        ))}
      </ul>
      {matches.length > limit && <button type="button" onClick={() => setLimit(limit + PAGE_SIZE)}>{t("cask.parts.more")}</button>}
    </>
  );
}

export function CaskParts({ data, sheetId, selection, original, busy, onSelect, onOriginal, onLocate }: PartsProps) {
  const { t } = useTranslation("viewers");
  const [panel, setPanel] = useState<"parts" | "texts" | null>(null);
  const [draft, setDraft] = useState<CaskPart[]>([]);
  const close = () => setPanel(null);
  const names = selection.map((id) => t(`cask.parts.${id}`));
  const label = original ? t("cask.parts.original") : names.length <= 2 ? names.join(" + ")
    : t("cask.parts.combination", { name: names[0], n: names.length - 1 });
  return (
    <>
      <button type="button" className="small cask-choose" aria-haspopup="dialog" disabled={busy}
        title={original ? t("cask.parts.choose") : names.join(" + ")}
        onClick={() => { setDraft(selection); setPanel("parts"); }}>
        {t("cask.parts.view", { name: label })}
      </button>
      {selection.length > 0 && (
        <button type="button" className="small cask-original" disabled={busy} onClick={() => onOriginal(!original)}>
          {original ? t("cask.parts.restore") : t("cask.parts.openOriginal")}
        </button>
      )}
      {data.texts.length > 0 && (
        <button type="button" className="small cask-read" aria-haspopup="dialog" disabled={busy} onClick={() => setPanel("texts")}>
          {t("cask.parts.texts")}
        </button>
      )}
      {panel === "parts" && (
        <Panel title={t("cask.parts.choose")} close={close}>
          <p>{t("cask.parts.hint")}</p>
          <div className="cask-groups">
            {data.groups.map(({ id, count }) => (
              <label key={id}>
                <input type="checkbox" checked={draft.includes(id)}
                  onChange={(e) => setDraft(e.target.checked ? [...draft, id] : draft.filter((part) => part !== id))} />
                <span>{t(`cask.parts.${id}`)}</span>
                <span>{count > 0 ? formatNumber(count) : t("cask.parts.nested")}</span>
              </label>
            ))}
          </div>
          {!draft.length && <p role="status">{t("cask.parts.needOne")}</p>}
          <footer>
            <button type="button" className="primary" disabled={!draft.length} onClick={() => {
              onSelect(CASK_PARTS.filter((part) => draft.includes(part)));
              close();
            }}>{t("cask.parts.apply")}</button>
          </footer>
        </Panel>
      )}
      {panel === "texts" && (
        <Panel title={t("cask.parts.texts")} close={close}>
          <TextList data={data} sheetId={sheetId} onLocate={(item) => { onLocate(item); close(); }} />
        </Panel>
      )}
    </>
  );
}
