import type { IconName } from "../shared/ui/Icon";
import type { ShellKey } from "./navigation/nav";
import { webModules } from "./modules";

/** The grouped project menu; names are "shell" keys, rendered with t(). */

export type ProjectNavItem = { to: string; labelKey: ShellKey; icon: IconName; adminOnly?: boolean; systemAdmin?: boolean };
/** A core entry whose page comes from a module: shown only when that module is enabled. */
type CoreNavItem = ProjectNavItem & { module?: string };

/**
 * CASK 메뉴 — 시공사가 도면을 다루던 방식 그대로(대표 2026-12-14 "기존의 방식을 가져와 표준화 시키되 심플해야해"):
 * 받은 도면을 찾아(도면) → 원본을 보관하고(받은 파일) → 골조를 본다(3D). SiteKeep 의 나머지 메뉴(오늘·업무·납품 계획·
 * 검토·협업 조정·이슈·위치·자산·보고서·연동·시스템 상태)는 감춘다 — 코드는 그대로라 다시 켤 수 있다.
 */
const CORE_NAV: { titleKey: ShellKey; items: CoreNavItem[] }[] = [
  {
    titleKey: "projectNav.groups.drawings",
    items: [
      { to: "sheets", labelKey: "projectNav.items.sheets", icon: "sheets" },
      { to: "files", labelKey: "projectNav.items.receivedFiles", icon: "folder" },
      { to: "viewer", labelKey: "projectNav.items.model3d", icon: "cube" },
    ],
  },
  {
    titleKey: "projectNav.groups.admin",
    items: [
      { to: "deleted", labelKey: "projectNav.items.deleted", icon: "trash", adminOnly: true },
      { to: "settings", labelKey: "projectNav.items.settings", icon: "settings", adminOnly: true },
    ],
  },
];

type ProjectNavGroup = { titleKey: ShellKey; items: ProjectNavItem[] };
let built: { from: readonly unknown[]; nav: ProjectNavGroup[]; items: ProjectNavItem[] } | null = null;

/**
 * The project menu with the modules that are on. Module entries go after the core ones of their group;
 * "planning" ones first (İş Programı, Sözleşmeler, Metraj before Konumlar / Raporlar / Şartname). Built on
 * first use, after app/modules.ts turned the modules on, and again if the set changes.
 */
export function projectNav(): ProjectNavGroup[] {
  if (built?.from === webModules) return built.nav;
  const nav = CORE_NAV.map(({ items, ...rest }) => {
    const g = { ...rest, items: items.filter((i) => !i.module || webModules.some((m) => m.id === i.module)).map(({ module: _m, ...i }) => i) };
    const group = g.titleKey.split(".").pop();
    const extra = webModules.flatMap((m) => m.projectNav ?? []).filter((n) => n.group === group).map(({ group: _g, ...item }) => item);
    if (!extra.length) return g;
    const at = group === "planning" ? 0 : g.items.length;
    return { ...g, items: [...g.items.slice(0, at), ...extra, ...g.items.slice(at)] };
  });
  built = { from: webModules, nav, items: nav.flatMap((group) => group.items) };
  return nav;
}

export function projectNavItems(): ProjectNavItem[] {
  projectNav();
  return built!.items;
}
