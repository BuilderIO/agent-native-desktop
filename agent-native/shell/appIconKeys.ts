export type AppIconTone =
  | "blue"
  | "rose"
  | "amber"
  | "emerald"
  | "violet"
  | "cyan"
  | "pink"
  | "orange"
  | "indigo"
  | "teal"
  | "red"
  | "lime"
  | "sky"
  | "fuchsia"
  | "slate";

export const APP_ICON_TONES: Readonly<Record<string, AppIconTone>> = {
  apps: "slate",
  mail: "blue",
  calendar: "rose",
  "calendar-time": "rose",
  notes: "amber",
  file: "slate",
  checklist: "emerald",
  table: "emerald",
  presentation: "violet",
  brain: "indigo",
  "chart-bar": "cyan",
  "chart-line": "cyan",
  palette: "pink",
  video: "orange",
  microphone: "red",
  forms: "teal",
  hash: "violet",
  messages: "indigo",
  users: "teal",
  share: "violet",
  bolt: "amber",
  article: "amber",
  "trending-up": "emerald",
  filter: "sky",
  rocket: "orange",
  world: "sky",
  book: "indigo",
  activity: "rose",
  map: "lime",
  history: "slate",
  school: "blue",
  "git-pull-request": "violet",
  receipt: "teal",
  heartbeat: "red",
  lifebuoy: "orange",
  signature: "fuchsia",
  "alert-triangle": "amber",
  trophy: "amber",
  radar: "lime",
  "layout-grid": "blue",
  flame: "red",
  "phone-call": "emerald",
  "target-arrow": "rose",
  compass: "cyan",
  "git-merge": "fuchsia",
  qrcode: "slate",
  refresh: "teal",
  briefcase: "orange",
  wand: "fuchsia",
  gauge: "sky",
  send: "blue",
  sitemap: "indigo",
  "arrows-exchange": "lime",
  cube: "cyan",
  hexagon: "violet",
  diamond: "pink",
  planet: "indigo",
  puzzle: "emerald",
  bulb: "amber",
  leaf: "lime",
  flag: "red",
};

export const APP_ICON_KEYS: readonly string[] = Object.keys(APP_ICON_TONES);

export const FALLBACK_APP_ICON_KEYS: readonly string[] = [
  "cube",
  "hexagon",
  "diamond",
  "planet",
  "puzzle",
  "bulb",
  "leaf",
  "flag",
];

export function fallbackAppIconKey(seed: string): string {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash = Math.imul(hash ^ seed.charCodeAt(i), 16777619) >>> 0;
  }
  return FALLBACK_APP_ICON_KEYS[hash % FALLBACK_APP_ICON_KEYS.length] ?? "cube";
}

export function resolveAppIconKey(icon: string | undefined, seed: string): string {
  return icon && Object.hasOwn(APP_ICON_TONES, icon) ? icon : fallbackAppIconKey(seed);
}
