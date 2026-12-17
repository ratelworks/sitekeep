/**
 * Security classification of information containers (ISO 19650-5, issue #279): every folder and
 * file carries a class such as Açık / Kurum İçi / Hassas. A folder's class is the default of its
 * subfolders and files (the nearest folder that sets one wins); a file or subfolder can be set
 * higher than what it inherits by anyone who may edit it, lower only by a project administrator.
 *
 * Each class names its rules. Members outside `allowedRoleIds` (project administrators are always
 * allowed) are held by the rules that are on:
 *   hideFromOthers    the file or folder is not shown to them at all (404, left out of lists)
 *   restrictDownload  no download, copy, zip or export of the content
 *   restrictShare     no public share link and no sending to people outside the project
 *   restrictOutbound  the content does not go to outside connections: MCP clients, Autodesk Forma,
 *                     AI providers
 * and, for everyone:
 *   watermark         previews and PDF downloads carry the viewer's name, the time and the class
 *   logAccess         every opening of the file is written to the activity log (audit_log)
 *
 * The project keeps its own list (project_security_classes, migration 0081); a project without
 * rows uses DEFAULT_SECURITY_CLASSES. Folders and files store the class code.
 */

export interface SecurityClassRules {
  hideFromOthers: boolean;
  restrictDownload: boolean;
  restrictShare: boolean;
  restrictOutbound: boolean;
  watermark: boolean;
  logAccess: boolean;
  /** Project roles (and task teams) that the restrictions do not hold back. */
  allowedRoleIds: string[];
}

export interface SecurityClass extends SecurityClassRules {
  /** Stable code stored on folders and files: lower-case letters, digits, "-" and "_". */
  code: string;
  name: string;
  /** Order of the classes: a higher rank is more restricted. */
  rank: number;
  description?: string | null;
}

export type SecurityClassDto = SecurityClass;

/** The class fields of a file or folder in API responses. */
export interface SecurityClassFields {
  /** Effective class code (own or inherited). */
  securityClass?: string;
  /** Name of the effective class, for clients that do not load the project's list. */
  securityClassName?: string;
  /** The class set on this item itself; null = inherited from the folder above. */
  securityClassOwn?: string | null;
}

export const SECURITY_CLASS_CODE_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

const NO_RULES: SecurityClassRules = {
  hideFromOthers: false,
  restrictDownload: false,
  restrictShare: false,
  restrictOutbound: false,
  watermark: false,
  logAccess: false,
  allowedRoleIds: [],
};

const DEFAULT_NAMES: Record<string, { tr: string; en: string; ko: string }> = {
  open: { tr: "Açık", en: "Public", ko: "공개" },
  internal: { tr: "Kurum İçi", en: "Internal", ko: "사내" },
  sensitive: { tr: "Hassas", en: "Sensitive", ko: "민감" },
};

/** 읽는 사람 언어의 기본 이름 — CASK 는 한국어(ko)가 기본. */
function pick(d: { tr: string; en: string; ko: string }, lang: string): string {
  if (lang.startsWith("ko")) return d.ko;
  return lang.startsWith("en") ? d.en : d.tr;
}

/** The list a project starts with: Açık, Kurum İçi (no public links), Hassas (every rule on). */
export function defaultSecurityClasses(lang: string = "tr"): SecurityClass[] {
  const name = (code: string) => pick(DEFAULT_NAMES[code]!, lang);
  return [
    { code: "open", name: name("open"), rank: 0, ...NO_RULES, allowedRoleIds: [] },
    { code: "internal", name: name("internal"), rank: 10, ...NO_RULES, restrictShare: true, allowedRoleIds: [] },
    {
      code: "sensitive",
      name: name("sensitive"),
      rank: 20,
      hideFromOthers: true,
      restrictDownload: true,
      restrictShare: true,
      restrictOutbound: true,
      watermark: true,
      logAccess: true,
      allowedRoleIds: [],
    },
  ];
}

export const DEFAULT_SECURITY_CLASSES: readonly SecurityClass[] = defaultSecurityClasses("tr");

/**
 * The name a reader sees: a built-in class (open / internal / sensitive) still carrying its seeded
 * name is shown in the reader's language; a renamed or added class keeps the name it was given.
 */
export function shownSecurityClassName(c: Pick<SecurityClass, "code" | "name">, lang: string = "tr"): string {
  const d = DEFAULT_NAMES[c.code];
  if (d && (c.name === d.tr || c.name === d.en || c.name === d.ko)) return pick(d, lang);
  return c.name;
}

/** Classes sorted from the least to the most restricted. */
export function sortSecurityClasses<T extends Pick<SecurityClass, "rank" | "code">>(list: readonly T[]): T[] {
  return [...list].sort((a, b) => a.rank - b.rank || a.code.localeCompare(b.code));
}

/** The least restricted class: what a folder without any class above it has. */
export function baseSecurityClass<T extends Pick<SecurityClass, "rank" | "code">>(list: readonly T[]): T {
  const sorted = sortSecurityClasses(list);
  if (!sorted.length) throw new Error("empty security class list");
  return sorted[0]!;
}

/**
 * Rank of a code in the list. An unknown code (a class removed from the list) counts as the most
 * restricted one, so removing a class never opens its files.
 */
export function securityClassRank(list: readonly Pick<SecurityClass, "rank" | "code">[], code: string | null | undefined): number {
  if (!code) return baseSecurityClass(list).rank;
  const c = list.find((x) => x.code === code);
  return c ? c.rank : Math.max(...list.map((x) => x.rank));
}

/** True when going from `from` to `to` lowers the class (only project administrators may). */
export function isSecurityDowngrade(list: readonly Pick<SecurityClass, "rank" | "code">[], from: string, to: string): boolean {
  return securityClassRank(list, to) < securityClassRank(list, from);
}

/** Problems of a class list an administrator wants to save; empty = fine. */
export function securityClassListErrors(list: readonly SecurityClass[]): string[] {
  const errors: string[] = [];
  if (!list.length) errors.push("empty");
  const codes = new Set<string>();
  const ranks = new Set<number>();
  for (const c of list) {
    if (!SECURITY_CLASS_CODE_RE.test(c.code)) errors.push(`code:${c.code}`);
    if (codes.has(c.code)) errors.push(`duplicateCode:${c.code}`);
    if (ranks.has(c.rank)) errors.push(`duplicateRank:${c.rank}`);
    if (!c.name.trim()) errors.push(`name:${c.code}`);
    codes.add(c.code);
    ranks.add(c.rank);
  }
  return errors;
}

/** True when the principal is not held back by the class's restrictions. */
export function securityClassAllows(
  c: Pick<SecurityClassRules, "allowedRoleIds">,
  principal: { projectAdmin?: boolean; roleIds?: readonly string[]; teamIds?: readonly string[] },
): boolean {
  if (principal.projectAdmin) return true;
  const mine = new Set([...(principal.roleIds ?? []), ...(principal.teamIds ?? [])]);
  return c.allowedRoleIds.some((id) => mine.has(id));
}
