import { Fragment, useEffect, useState } from "react";
import { Link, Outlet, useLocation } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { PRIVACY_CHANGED_EVENT, privacyApi } from "../../shared/api/api-privacy";
import { useAuth } from "../context/auth";
import { prefetchCommonPages } from "../routes/pages";
import { TopBar } from "./TopBar";
import { ShortcutsHost } from "./Shortcuts";
import { HelpHost } from "./HelpPanel";
import { FeedbackHost } from "./Feedback";
import { countView, startUsage } from "../../shared/lib/usage";
import { CompanyFooter } from "../../shared/ui/CompanyFooter";

export function Shell() {
  const { user } = useAuth();
  // Re-renders on a language switch; the routed page is mounted anew under it (key below).
  const { i18n } = useTranslation();
  // After the first paint, the most used pages are fetched in the background (#206).
  useEffect(() => prefetchCommonPages(), []);
  // Usage count (#207 §11): only page patterns, only when Gizlilik Merkezi turned it on.
  const location = useLocation();
  useEffect(() => void startUsage(), []);
  useEffect(() => countView(location.pathname), [location.pathname]);

  return (
    <div className="app">
      <TopBar />
      {user?.isAdmin && <KillSwitchBanner />}
      <main className="main">
        {/* Pages load the server's texts (in the request's language) when they mount: a language
            switch mounts them again, so nothing stays in the old language until a reload (#289). */}
        <Fragment key={i18n.language}>
          <Outlet />
        </Fragment>
        {/* ux-guide F-09: 회사 표기는 본문 흐름 맨 끝 */}
        <CompanyFooter />
      </main>
      <ShortcutsHost />
      <HelpHost />
      <FeedbackHost />
    </div>
  );
}

function KillSwitchBanner() {
  const { t } = useTranslation("shell");
  const [on, setOn] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () =>
      void privacyApi.status().then(
        (status) => alive && setOn(status.killSwitch),
        () => undefined,
      );
    load();
    window.addEventListener(PRIVACY_CHANGED_EVENT, load);
    return () => {
      alive = false;
      window.removeEventListener(PRIVACY_CHANGED_EVENT, load);
    };
  }, []);

  if (!on) return null;

  return (
    <div className="privacy-banner" role="status">
      {t("privacyBanner.message")} <Link to="/administration?tab=privacy">{t("privacyBanner.link")}</Link>
    </div>
  );
}
