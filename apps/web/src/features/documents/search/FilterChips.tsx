import { Icon } from "../../../shared/ui/Icon";
import { useTranslation } from "react-i18next";
import { SEARCH_EMPTY_VALUE, type DocSearchParams, type FolderState, type SearchReviewFilter } from "@sitekeep/shared";
import { useLabel } from "../../../i18n";

interface Chip {
  key: string;
  text: string;
  next: DocSearchParams;
}

/** Drops one value from a list parameter (the parameter goes away with its last value). */
function without<T>(list: T[] | undefined, v: T): T[] | undefined {
  const next = (list ?? []).filter((x) => x !== v);
  return next.length ? next : undefined;
}

/** The search without any filter: the text, the scope and the display options stay. */
export function clearFilters(p: DocSearchParams): DocSearchParams {
  return { q: p.q, content: p.content, folderId: p.folderId, folderIds: p.folderIds, subfolders: p.subfolders, trash: p.trash, group: p.group, sort: p.sort, dir: p.dir };
}

/**
 * The filters of the search shown, as removable tags above the results, with "Tümünü temizle"
 * (#191 filters 7): what narrows the list stays visible when the panel is closed.
 */
export function FilterChips({
  params,
  names,
  onChange,
}: {
  params: DocSearchParams;
  /** User and company names by id (the panel's lists), for the uploader and company tags. */
  names: Map<string, string>;
  onChange(next: DocSearchParams): void;
}) {
  const { t } = useTranslation("documents");
  const label = useLabel();
  const p = params;
  const chips: Chip[] = [];
  const add = (key: string, text: string, next: DocSearchParams) => chips.push({ key, text, next });
  for (const e of p.ext ?? []) add(`ext:${e}`, `.${e}`, { ...p, ext: without(p.ext, e) });
  for (const s of p.states ?? []) add(`state:${s}`, label("folderState", s), { ...p, states: without<FolderState>(p.states, s) });
  for (const s of p.suitability ?? []) add(`suit:${s}`, s, { ...p, suitability: without(p.suitability, s) });
  if (p.revision) add("rev", `${t("searchPanel.filters.revision")}: ${p.revision}`, { ...p, revision: undefined });
  if (p.latestRevision) add("latest", t("searchPanel.filters.latest"), { ...p, latestRevision: undefined });
  for (const u of p.uploadedBy ?? []) add(`up:${u}`, `${t("searchPanel.filters.uploadedBy")}: ${names.get(u) ?? "…"}`, { ...p, uploadedBy: without(p.uploadedBy, u) });
  for (const c of p.companies ?? []) add(`co:${c}`, `${t("searchPanel.filters.company")}: ${names.get(c) ?? "…"}`, { ...p, companies: without(p.companies, c) });
  if (p.updatedFrom || p.updatedTo)
    add("updated", `${t("searchPanel.filters.updated")}: ${p.updatedFrom ?? "…"} → ${p.updatedTo ?? "…"}`, { ...p, updatedFrom: undefined, updatedTo: undefined });
  if (p.addedFrom || p.addedTo) add("added", `${t("searchPanel.filters.added")}: ${p.addedFrom ?? "…"} → ${p.addedTo ?? "…"}`, { ...p, addedFrom: undefined, addedTo: undefined });
  if (p.version) add("version", `${t("searchPanel.filters.version")}: ${p.version}`, { ...p, version: undefined });
  for (const r of p.review ?? [])
    add(`rev:${r}`, r === "pending" || r === "none" ? t(`searchPanel.filters.review_${r}`) : label("outcome", r), { ...p, review: without<SearchReviewFilter>(p.review, r) });
  if (p.locked) add("locked", t("searchPanel.filters.locked"), { ...p, locked: undefined });
  for (const [k, v] of Object.entries(p.attrs ?? {}))
    if (v.trim()) {
      const attrs = { ...p.attrs };
      delete attrs[k];
      add(`attr:${k}`, `${k}: ${v}`, { ...p, attrs: Object.keys(attrs).length ? attrs : undefined });
    }
  for (const [k, values] of Object.entries(p.attrValues ?? {}))
    for (const v of values) {
      const rest = without(values, v);
      const attrValues = { ...p.attrValues };
      if (rest) attrValues[k] = rest;
      else delete attrValues[k];
      add(`attrIn:${k}:${v}`, `${k}: ${v === SEARCH_EMPTY_VALUE ? t("searchPanel.filters.emptyValue") : v}`, { ...p, attrValues: Object.keys(attrValues).length ? attrValues : undefined });
    }
  for (const [k, values] of Object.entries(p.codes ?? {}))
    for (const v of values) {
      const rest = without(values, v);
      const codes = { ...p.codes };
      if (rest) codes[k] = rest;
      else delete codes[k];
      add(`code:${k}:${v}`, `${k}: ${v}`, { ...p, codes: Object.keys(codes).length ? codes : undefined });
    }
  if (!chips.length) return null;
  return (
    <div className="search-filter-chips" data-testid="search-filter-chips">
      {chips.map((c) => (
        <button key={c.key} type="button" className="badge info" onClick={() => onChange(c.next)} aria-label={t("searchPanel.filters.removeValue", { value: c.text })}>
          {c.text} <Icon name="close" />
        </button>
      ))}
      <button type="button" className="ghost small" onClick={() => onChange(clearFilters(p))} data-testid="search-clear-filters">
        {t("searchPanel.filters.clearAll")}
      </button>
    </div>
  );
}
