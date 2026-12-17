/**
 * Product name and edition (docs/brand/README.md, docs/MIMARI.md §1). The edition follows the modules
 * the server runs (app/modules.ts): none is SiteKeep Community, any is SiteKeep Enterprise. Read at
 * render time, after the modules are known. Product names are not translated.
 */
import { webModules } from "./modules";

export const PRODUCT_NAME = "CASK";
export type Edition = "Community" | "Enterprise";
export const edition = (): Edition => (webModules.length ? "Enterprise" : "Community");
/** 화면에 보이는 제품 이름 — 덧붙임 없이 「CASK」(대표 2026-12-14). 수정한 포크라 SiteKeep 이름은 쓰지 않는다 */
export const editionName = (): string => PRODUCT_NAME;
