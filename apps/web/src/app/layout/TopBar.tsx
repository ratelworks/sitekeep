import { useEffect, useRef, useState, type RefObject } from "react";
import { Link, useMatch, useNavigate } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { type ProjectDto } from "@sitekeep/shared";
import { api, dataLocale } from "../../shared/api/api";
import { useAuth } from "../context/auth";
import { BrandMark, BrandName } from "../../shared/ui/BrandMark";
import { editionName } from "../brand";
import { Icon } from "../../shared/ui/Icon";
import { LoadingIndicator } from "../../shared/ui/LoadingIndicator";
import { OfflineIndicator } from "../../offline/OfflineIndicator";

/** Closes a popover on outside click or Escape. */
function useDismiss(ref: RefObject<HTMLElement | null>, open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [ref, open, close]);
}

function useProjects() {
  const [projects, setProjects] = useState<ProjectDto[] | null>(null);
  useEffect(() => {
    api.projects().then(setProjects, () => setProjects([]));
  }, []);
  return projects;
}

export function TopBar() {
  const { t } = useTranslation("shell");
  const match = useMatch("/projects/:pid/*");
  const projects = useProjects();
  const current = projects?.find((p) => p.id === match?.params.pid) ?? null;
  return (
    <header className="topbar">
      <Link to="/home" className="brand" aria-label={t("topbar.homeLabel")} title={editionName()}>
        <BrandMark size={24} />
        <BrandName />
      </Link>
      <span className="topbar-sep" />
      <ProjectSwitcher projects={projects} current={current} />
      {/* CASK 머리: 로고 · 현장 고르기 · 사람만(대표 2026-12-14 "내 할일 알림 등등 필요없는게 너무 많아").
          찾기·언어·둘러보기·내 할 일·업데이트·알림은 감춘다 — 코드는 그대로 */}
      <div className="spacer" />
      <OfflineIndicator />
      <AccountMenu />
    </header>
  );
}

function ProjectSwitcher({ projects, current }: { projects: ProjectDto[] | null; current: ProjectDto | null }) {
  const { t } = useTranslation("shell");
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  useDismiss(box, open, () => setOpen(false));
  return (
    <div className="topbar-popover" ref={box}>
      <button className="topbar-switcher" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="menu">
        {/* 고른 프로젝트가 없으면 이름표 없이 「프로젝트 선택」 한 마디만 — 이름표 뒤에 같은 낱말이 또 오지 않게(가이드 P-04) */}
        {current && <span className="topbar-switcher-label">{t("topbar.project")}</span>}
        <span className="topbar-switcher-value">{current ? `${current.code} · ${current.name}` : t("topbar.chooseProject")}</span>
        <svg className="icon chevron" viewBox="0 0 24 24" aria-hidden="true">
          <path d="m7 10 5 5 5-5" />
        </svg>
      </button>
      {open && (
        <div className="menu menu-wide" role="menu">
          <div className="menu-heading">{t("topbar.projects")}</div>
          {projects === null && <LoadingIndicator compact />}
          {projects?.length === 0 && <div className="menu-empty">{t("topbar.noProjects")}</div>}
          <div className="menu-scroll">
            {projects?.map((p) => (
              <button
                key={p.id}
                role="menuitem"
                className={`menu-item${p.id === current?.id ? " selected" : ""}`}
                onClick={() => {
                  setOpen(false);
                  navigate(`/projects/${p.id}/sheets`);
                }}
              >
                <span className="mono-tag">{p.code}</span>
                <span className="menu-item-text">{p.name}</span>
                {p.id === current?.id && (
                  <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="m5 12 4.5 4.5L19 7" />
                  </svg>
                )}
              </button>
            ))}
          </div>
          <div className="menu-footer">
            <Link to="/home" onClick={() => setOpen(false)}>
              {t("topbar.allProjects")}
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}

function AccountMenu() {
  const { t } = useTranslation("shell");
  const { user, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  useDismiss(box, open, () => setOpen(false));
  const initials = (user?.name ?? "")
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toLocaleUpperCase(dataLocale());

  function goTo(path: string) {
    setOpen(false);
    navigate(path);
  }

  return (
    <div className="topbar-popover" ref={box}>
      <button className="topbar-account" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="menu" title={user?.email}>
        <span className="account-avatar">{initials}</span>
        <span className="topbar-account-name">{user?.name}</span>
      </button>
      {open && (
        <div className="menu menu-right" role="menu">
          <div className="menu-profile">
            <span className="account-avatar large">{initials}</span>
            <div>
              <strong>{user?.name}</strong>
              <span>{user?.email}</span>
            </div>
          </div>
          <button role="menuitem" className="menu-item" onClick={() => goTo("/account")}>
            <Icon name="settings" />
            <span className="menu-item-text">{t("topbar.accountSettings")}</span>
          </button>
          {/* CASK: 둘러보기·도움말·단축키·의견 보내기는 감춘다 */}
          <button role="menuitem" className="menu-item" onClick={() => goTo("/about")}>
            <Icon name="info" />
            <span className="menu-item-text">{t("topbar.about")}</span>
          </button>
          {(user?.isAdmin || user?.isAuditor) && (
            <button role="menuitem" className="menu-item" onClick={() => goTo("/administration")}>
              <Icon name="layers" />
              <span className="menu-item-text">{t("topbar.systemAdmin")}</span>
            </button>
          )}
          <div className="menu-divider" />
          <button
            role="menuitem"
            className="menu-item"
            onClick={() => {
              setOpen(false);
              void logout();
            }}
          >
            <Icon name="logout" />
            <span className="menu-item-text">{t("topbar.signOut")}</span>
          </button>
        </div>
      )}
    </div>
  );
}
