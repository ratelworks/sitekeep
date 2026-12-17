/**
 * "Yardım" (#207 §8): a short text about the page the person is on, what to do first, a link to the
 * page tour, the keyboard shortcuts and the glossary (İş, Kayıt, Görev…). Opened from the "?" button
 * beside the breadcrumbs or from the account menu; Esc or the close button shuts it.
 */
import { Icon } from "../../shared/ui/Icon";
import { useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { PAGE_TOUR_EVENT, pageTourFor } from "../../features/onboarding/page-tours";
import { openShortcuts } from "./Shortcuts";
import { openFeedback } from "./Feedback";
import "./help.css";

export const HELP_EVENT = "sitekeep:help";

export function openHelp() {
  window.dispatchEvent(new Event(HELP_EVENT));
}

/** Pages with their own help text; any other page shows the general one. */
export const HELP_PAGES = [
  "today",
  "works",
  "files",
  "sheets",
  "delivery-plan",
  "reviews",
  "viewer",
  "coordination",
  "issues",
  "locations",
  "assets",
  "reports",
  "bridges",
  "deleted",
  "settings",
  "home",
  "tasks",
] as const;
export type HelpPage = (typeof HELP_PAGES)[number] | "general";

/** "/projects/x/issues/123" → "issues", "/home" → "home". */
export function helpPageFor(pathname: string): HelpPage {
  const parts = pathname.split("/").filter(Boolean);
  const section = parts[0] === "projects" ? (parts[2] ?? "today") : (parts[0] ?? "home");
  const key = section === "view" ? "files" : section === "" ? "today" : section;
  return (HELP_PAGES as readonly string[]).includes(key) ? (key as HelpPage) : "general";
}

/** Everyday words of the interface (docs/product/TERMINOLOGY.md, "Günlük terimler"). */
export const GLOSSARY = ["is", "kayit", "gorev", "sorun", "inceleme", "onay", "form", "durum"] as const;

export function HelpButton() {
  const { t } = useTranslation("onboarding");
  return (
    <button type="button" className="ghost small help-btn" onClick={openHelp} aria-haspopup="dialog" data-testid="help-open" title={t("help.open")}>
      <span aria-hidden="true" className="help-btn-mark">
        ?
      </span>
      <span>{t("help.button")}</span>
    </button>
  );
}

export function HelpHost() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(HELP_EVENT, onOpen);
    return () => window.removeEventListener(HELP_EVENT, onOpen);
  }, []);
  return open ? <HelpPanel onClose={() => setOpen(false)} /> : null;
}

function HelpPanel({ onClose }: { onClose(): void }) {
  const { t } = useTranslation("onboarding");
  const location = useLocation();
  const page = helpPageFor(location.pathname);
  const section = location.pathname.split("/")[3] ?? "";
  const tour = location.pathname.startsWith("/projects/") && !!pageTourFor(section);
  const panel = useRef<HTMLElement>(null);
  const back = useRef<Element | null>(null);
  const k = (key: string) => t(`help.pages.${page}.${key}` as never, { defaultValue: "" }) as string;
  const tips = ["tip1", "tip2", "tip3"].map(k).filter(Boolean);
  const video = k("video");

  useEffect(() => {
    back.current = document.activeElement;
    panel.current?.querySelector<HTMLElement>("button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      (back.current as HTMLElement | null)?.focus?.();
    };
  }, [onClose]);

  return (
    <aside ref={panel} className="help-panel" role="complementary" aria-label={t("help.title")} data-testid="help-panel">
      <div className="row">
        <h2 style={{ margin: 0 }}>{k("title")}</h2>
        <div className="spacer" />
        <button type="button" className="ghost" aria-label={t("help.close")} onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <p>{k("body")}</p>
      {tips.length > 0 && (
        <>
          <h3>{t("help.firstSteps")}</h3>
          <ul className="help-tips">
            {tips.map((tip) => (
              <li key={tip}>{tip}</li>
            ))}
          </ul>
        </>
      )}
      <div className="row wrap" style={{ gap: 8 }}>
        {tour && (
          <button
            type="button"
            onClick={() => {
              onClose();
              window.dispatchEvent(new Event(PAGE_TOUR_EVENT));
            }}
          >
            {t("help.startTour")}
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            onClose();
            openShortcuts();
          }}
        >
          {t("help.shortcuts")}
        </button>
        <button
          type="button"
          onClick={() => {
            onClose();
            void openFeedback();
          }}
        >
          {t("help.feedback")}
        </button>
        {video && (
          <a className="help-video" href={video} target="_blank" rel="noreferrer">
            {t("help.video")}
          </a>
        )}
      </div>
      <details className="help-glossary">
        <summary>{t("help.glossaryTitle")}</summary>
        <dl>
          {GLOSSARY.map((g) => (
            <div key={g}>
              <dt>{t(`help.glossary.${g}.term`)}</dt>
              <dd>{t(`help.glossary.${g}.text`)}</dd>
            </div>
          ))}
        </dl>
      </details>
    </aside>
  );
}
