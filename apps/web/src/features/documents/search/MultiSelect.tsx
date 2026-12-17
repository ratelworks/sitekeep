import { Icon } from "../../../shared/ui/Icon";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

export interface MultiSelectOption {
  value: string;
  label: string;
  /** Files in scope with this value (facets); undefined while counts load. */
  count?: number;
}

/** Up to this many options show as toggle buttons; more get a searchable list. */
const BUTTONS_MAX = 10;
/** Rows of the searchable list rendered at once (the rest is reached by typing). */
const LIST_MAX = 100;

/**
 * A searchable multi-select with counts (#191 filters 1): a few values are toggle buttons ("S2 (412)"),
 * more values a type-to-find list with check boxes; the chosen values are removable tags. Values
 * whose count is 0 are hidden unless chosen. Every search panel filter with values uses it.
 */
export function MultiSelect({
  label,
  options,
  selected,
  onChange,
  testId,
  hideZero = true,
}: {
  label: string;
  options: MultiSelectOption[];
  selected: string[] | undefined;
  onChange(next: string[] | undefined): void;
  testId?: string;
  hideZero?: boolean;
}) {
  const { t } = useTranslation("documents");
  const [find, setFind] = useState("");
  const [open, setOpen] = useState(false);
  const chosen = selected ?? [];
  const shown = useMemo(
    () => options.filter((o) => chosen.includes(o.value) || !hideZero || o.count === undefined || o.count > 0),
    [options, chosen, hideZero],
  );
  // Chosen values missing from the options (a saved search, a value gone from scope) stay removable.
  const extra = chosen.filter((v) => !options.some((o) => o.value === v)).map((v) => ({ value: v, label: v, count: 0 }));
  const all = [...shown, ...extra];
  const toggle = (v: string) => {
    const next = chosen.includes(v) ? chosen.filter((x) => x !== v) : [...chosen, v];
    onChange(next.length ? next : undefined);
  };
  const text = (o: MultiSelectOption) => (o.count !== undefined && o.count > 0 ? `${o.label} (${o.count})` : o.label);

  if (all.length <= BUTTONS_MAX)
    return (
      <div className="search-panel-field" data-testid={testId}>
        <label>{label}</label>
        {all.length ? (
          <div className="seg wrap">
            {all.map((o) => (
              <button
                key={o.value}
                type="button"
                className={chosen.includes(o.value) ? "active small" : "small"}
                aria-pressed={chosen.includes(o.value)}
                onClick={() => toggle(o.value)}
              >
                {text(o)}
              </button>
            ))}
          </div>
        ) : (
          <span className="muted small">{t("searchPanel.filters.noValues")}</span>
        )}
      </div>
    );

  const needle = find.trim().toLocaleLowerCase("tr-TR");
  const matches = all.filter((o) => !needle || o.label.toLocaleLowerCase("tr-TR").includes(needle) || o.value.toLocaleLowerCase("tr-TR").includes(needle));
  return (
    <div className="search-panel-field multi-select" data-testid={testId}>
      <label>{label}</label>
      {chosen.length > 0 && (
        <div className="row wrap" style={{ gap: 4 }}>
          {chosen.map((v) => (
            <button key={v} type="button" className="active small" aria-pressed onClick={() => toggle(v)} aria-label={t("searchPanel.filters.removeValue", { value: all.find((o) => o.value === v)?.label ?? v })}>
              {all.find((o) => o.value === v)?.label ?? v} <Icon name="close" />
            </button>
          ))}
        </div>
      )}
      <input
        type="search"
        className="small"
        aria-label={t("searchPanel.filters.findValue", { name: label })}
        placeholder={t("searchPanel.filters.findPlaceholder", { count: all.length })}
        value={find}
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setFind(e.target.value);
          setOpen(true);
        }}
      />
      {open && (
        <div className="multi-select-list" role="listbox" aria-multiselectable aria-label={label}>
          {matches.slice(0, LIST_MAX).map((o) => (
            <label key={o.value} className="row multi-select-option" role="option" aria-selected={chosen.includes(o.value)}>
              <input type="checkbox" style={{ width: "auto" }} checked={chosen.includes(o.value)} onChange={() => toggle(o.value)} />
              <span className="multi-select-label">{o.label}</span>
              {o.count !== undefined && <span className="muted small">{o.count}</span>}
            </label>
          ))}
          {matches.length > LIST_MAX && <span className="muted small">{t("searchPanel.filters.moreValues", { count: matches.length - LIST_MAX })}</span>}
          {!matches.length && <span className="muted small">{t("searchPanel.filters.noValues")}</span>}
          <button type="button" className="ghost small" onClick={() => setOpen(false)}>
            {t("searchPanel.filters.closeList")}
          </button>
        </div>
      )}
    </div>
  );
}
