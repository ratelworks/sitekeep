/**
 * "Hızlı erişim" above the folder tree (#207 P2): favourite files, recently opened files and files
 * shared with the caller (sent works addressed to their firm or assigned to them). A list loads
 * when it is opened; a click opens the file in its folder.
 */
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { QuickFileDto, QuickFileList } from "@sitekeep/shared";
import { documentsApi } from "./api";
import { Icon, type IconName } from "../../shared/ui/Icon";
import { formatDate } from "../../shared/api/api";

const LISTS: { id: QuickFileList; icon: IconName }[] = [
  { id: "favourites", icon: "star" },
  { id: "recent", icon: "clock" },
  { id: "shared", icon: "inbox" },
];

/** Fired (on window) when a favourite was added or removed: the open list reloads. */
export const FAVOURITES_CHANGED = "sk:favourites-changed";

export function QuickAccess({ projectId, onOpen }: { projectId: string; onOpen(file: QuickFileDto): void }) {
  const { t } = useTranslation("documents");
  const [open, setOpen] = useState<QuickFileList | null>(null);
  const [items, setItems] = useState<QuickFileDto[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const bump = () => setVersion((v) => v + 1);
    window.addEventListener(FAVOURITES_CHANGED, bump);
    return () => window.removeEventListener(FAVOURITES_CHANGED, bump);
  }, []);

  useEffect(() => {
    if (!open) return;
    const ctl = new AbortController();
    setItems(null);
    setError(null);
    documentsApi.quickFiles(projectId, open, ctl.signal).then(
      (list) => setItems(list),
      (e: Error) => {
        if (!ctl.signal.aborted) setError(e.message);
      },
    );
    return () => ctl.abort();
  }, [projectId, open, version]);

  return (
    <div className="quick-access" data-testid="quick-access">
      {LISTS.map((l) => (
        <div key={l.id}>
          <div
            className={`tree-node${open === l.id ? " active" : ""}`}
            style={{ paddingLeft: 8 }}
            role="button"
            tabIndex={0}
            aria-expanded={open === l.id}
            data-testid={`quick-${l.id}`}
            onClick={() => setOpen((o) => (o === l.id ? null : l.id))}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setOpen((o) => (o === l.id ? null : l.id));
              }
            }}
          >
            <span className="tree-toggle"><Icon name={open === l.id ? "chevronDown" : "chevronRight"} /></span>
            <span className="row-icon">
              <Icon name={l.icon} />
            </span>
            <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{t(`quick.${l.id}`)}</span>
          </div>
          {open === l.id && (
            <div className="quick-access-list" data-testid={`quick-list-${l.id}`}>
              {error && <div className="error small" style={{ paddingLeft: 30 }}>{error}</div>}
              {!error && !items && <div className="muted small" style={{ paddingLeft: 30 }}>{t("quick.loading")}</div>}
              {items?.length === 0 && <div className="muted small" style={{ paddingLeft: 30, paddingRight: 8 }}>{t(`quick.empty.${l.id}`)}</div>}
              {items?.map((f) => (
                <div
                  key={f.id}
                  className="tree-node"
                  style={{ paddingLeft: 30 }}
                  role="button"
                  tabIndex={0}
                  title={`${f.name}\n${f.folderPath}${f.via ? `\n${f.via}` : ""} · ${formatDate(f.at)}`}
                  onClick={() => onOpen(f)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") onOpen(f);
                  }}
                >
                  <span className="row-icon">
                    <Icon name={f.favourite ? "star" : "file"} />
                  </span>
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.name}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
