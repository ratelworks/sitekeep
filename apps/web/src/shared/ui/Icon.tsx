// CASK: 아이콘은 Material Symbols Outlined 하나(ux-guide U-32 — 아이콘 하나에 뜻 하나). 이름 → 글리프 대응은 이 한 곳.
const GLYPHS = {
  inbox: "inbox",
  folder: "folder",
  file: "draft",
  check: "task_alt",
  form: "assignment",
  cube: "deployed_code",
  layers: "layers",
  flag: "flag",
  alert: "warning",
  calendar: "calendar_month",
  pin: "location_on",
  chart: "bar_chart",
  doc: "description",
  sheets: "architecture",
  mail: "mail",
  pen: "edit",
  link: "link",
  eye: "visibility",
  eyeOff: "visibility_off",
  camera: "photo_camera",
  settings: "settings",
  spark: "auto_awesome",
  tour: "explore",
  globe: "language",
  logout: "logout",
  copy: "content_copy",
  tick: "check",
  trash: "delete",
  plus: "add",
  upload: "upload",
  download: "download",
  search: "search",
  filter: "filter_alt",
  star: "star",
  clock: "schedule",
  folderPlus: "create_new_folder",
  lock: "lock",
  refresh: "refresh",
  sort: "swap_vert",
  sortUp: "arrow_upward",
  info: "info",
  locate: "my_location",
  columns: "view_column",
  sortDown: "arrow_downward",
  ruler: "straighten",
  polyline: "polyline",
  area: "pentagon",
  angle: "architecture",
  snap: "point_scan",
  highlight: "ink_highlighter",
  rect: "crop_square",
  cloud: "cloud",
  arrow: "arrow_outward",
  text: "title",
  stamp: "approval",
  select: "near_me",
  scale: "square_foot",
  lightMode: "light_mode",
  darkMode: "dark_mode",
  fullscreen: "fullscreen",
  fullscreenExit: "fullscreen_exit",
  close: "close",
  chevronRight: "chevron_right",
  chevronLeft: "chevron_left",
  chevronDown: "keyboard_arrow_down",
  play: "play_arrow",
  swap: "swap_horiz",
  fitAll: "fit_screen",
  changes: "difference",
} as const;

export type IconName = keyof typeof GLYPHS;

export function Icon({ name, size, fill }: { name: IconName; size?: number; fill?: boolean }) {
  // CASK: 글자 옆 아이콘은 20 이상(글 16 보다 작게 그리지 않는다) — 원본의 14·16 지정은 기본 20 으로
  size = size && size > 20 ? size : undefined;
  return (
    <span className={`icon material-symbols-outlined${fill ? " icon-fill" : ""}`} aria-hidden="true"
      style={size ? { width: size, height: size, fontSize: size } : undefined}>
      {GLYPHS[name]}
    </span>
  );
}

const FILE_TONES: [string[], string][] = [
  [["pdf"], "pdf"],
  [["ifc", "rvt", "nwd", "nwc"], "model"],
  [["dwg", "dxf"], "cad"],
  [["xlsx", "xls", "csv"], "sheet"],
  [["docx", "doc"], "text"],
  [["png", "jpg", "jpeg"], "image"],
];

/** Compact extension tag ("PDF", "IFC"…) colour-coded by file family. */
export function FileTypeIcon({ ext }: { ext: string }) {
  const e = ext.toLowerCase();
  const tone = FILE_TONES.find(([list]) => list.includes(e))?.[1] ?? "other";
  return <span className={`file-type ${tone}`}>{(e || "file").slice(0, 4).toUpperCase()}</span>;
}
