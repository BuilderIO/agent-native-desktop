import { connectedAppArtwork } from "./workspaceArtwork";
import { LABS_WORKSPACE_ID } from "./appProfile";
import {
  IconActivity,
  IconAlertTriangle,
  IconApps,
  IconArrowsExchange,
  IconArticle,
  IconBolt,
  IconBook,
  IconBrain,
  IconBriefcase,
  IconBulb,
  IconCalendar,
  IconCalendarTime,
  IconChartBar,
  IconChartLine,
  IconChecklist,
  IconCompass,
  IconCube,
  IconDiamond,
  IconFile,
  IconFilter,
  IconFlag,
  IconFlame,
  IconForms,
  IconGauge,
  IconGitMerge,
  IconGitPullRequest,
  IconHash,
  IconHeartbeat,
  IconHexagon,
  IconHistory,
  IconLayoutGrid,
  IconLeaf,
  IconLifebuoy,
  IconMail,
  IconMap,
  IconMessages,
  IconMicrophone,
  IconNotes,
  IconPalette,
  IconPhoneCall,
  IconPlanet,
  IconPresentation,
  IconPuzzle,
  IconQrcode,
  IconRadar,
  IconReceipt,
  IconRefresh,
  IconRocket,
  IconSchool,
  IconSend,
  IconShare,
  IconSignature,
  IconSitemap,
  IconTable,
  IconTargetArrow,
  IconTrendingUp,
  IconTrophy,
  IconUsers,
  IconVideo,
  IconWand,
  IconWorld,
} from "@tabler/icons-react";
import type { CSSProperties } from "react";
import { APP_ICON_TONES, resolveAppIconKey } from "./appIconKeys";
import type { ShellAppEntry } from "./appProfile";

const icons = {
  apps: IconApps,
  mail: IconMail,
  calendar: IconCalendar,
  "calendar-time": IconCalendarTime,
  notes: IconNotes,
  file: IconFile,
  checklist: IconChecklist,
  table: IconTable,
  presentation: IconPresentation,
  brain: IconBrain,
  "chart-bar": IconChartBar,
  "chart-line": IconChartLine,
  palette: IconPalette,
  video: IconVideo,
  microphone: IconMicrophone,
  forms: IconForms,
  hash: IconHash,
  messages: IconMessages,
  users: IconUsers,
  share: IconShare,
  bolt: IconBolt,
  article: IconArticle,
  "trending-up": IconTrendingUp,
  filter: IconFilter,
  rocket: IconRocket,
  world: IconWorld,
  book: IconBook,
  activity: IconActivity,
  map: IconMap,
  history: IconHistory,
  school: IconSchool,
  "git-pull-request": IconGitPullRequest,
  receipt: IconReceipt,
  heartbeat: IconHeartbeat,
  lifebuoy: IconLifebuoy,
  signature: IconSignature,
  "alert-triangle": IconAlertTriangle,
  trophy: IconTrophy,
  radar: IconRadar,
  "layout-grid": IconLayoutGrid,
  flame: IconFlame,
  "phone-call": IconPhoneCall,
  "target-arrow": IconTargetArrow,
  compass: IconCompass,
  "git-merge": IconGitMerge,
  qrcode: IconQrcode,
  refresh: IconRefresh,
  briefcase: IconBriefcase,
  wand: IconWand,
  gauge: IconGauge,
  send: IconSend,
  sitemap: IconSitemap,
  "arrows-exchange": IconArrowsExchange,
  cube: IconCube,
  hexagon: IconHexagon,
  diamond: IconDiamond,
  planet: IconPlanet,
  puzzle: IconPuzzle,
  bulb: IconBulb,
  leaf: IconLeaf,
  flag: IconFlag,
};

interface AppIconToneClasses {
  readonly badge: string;
  readonly icon: string;
  /** Sets --app-mark-color, the tile tint AppMark mixes from. */
  readonly mark: string;
}

const tones = {
  blue: {
    badge:
      "bg-blue-500/12 text-blue-600 ring-blue-500/20 dark:bg-blue-400/14 dark:text-blue-400 dark:ring-blue-400/20",
    icon: "text-blue-600 dark:text-blue-400",
    mark: "[--app-mark-color:var(--color-blue-600)] dark:[--app-mark-color:var(--color-blue-400)]",
  },
  rose: {
    badge:
      "bg-rose-500/12 text-rose-600 ring-rose-500/20 dark:bg-rose-400/14 dark:text-rose-400 dark:ring-rose-400/20",
    icon: "text-rose-600 dark:text-rose-400",
    mark: "[--app-mark-color:var(--color-rose-600)] dark:[--app-mark-color:var(--color-rose-400)]",
  },
  amber: {
    badge:
      "bg-amber-500/12 text-amber-600 ring-amber-500/20 dark:bg-amber-400/14 dark:text-amber-400 dark:ring-amber-400/20",
    icon: "text-amber-600 dark:text-amber-400",
    mark: "[--app-mark-color:var(--color-amber-600)] dark:[--app-mark-color:var(--color-amber-400)]",
  },
  emerald: {
    badge:
      "bg-emerald-500/12 text-emerald-600 ring-emerald-500/20 dark:bg-emerald-400/14 dark:text-emerald-400 dark:ring-emerald-400/20",
    icon: "text-emerald-600 dark:text-emerald-400",
    mark: "[--app-mark-color:var(--color-emerald-600)] dark:[--app-mark-color:var(--color-emerald-400)]",
  },
  violet: {
    badge:
      "bg-violet-500/12 text-violet-600 ring-violet-500/20 dark:bg-violet-400/14 dark:text-violet-400 dark:ring-violet-400/20",
    icon: "text-violet-600 dark:text-violet-400",
    mark: "[--app-mark-color:var(--color-violet-600)] dark:[--app-mark-color:var(--color-violet-400)]",
  },
  cyan: {
    badge:
      "bg-cyan-500/12 text-cyan-600 ring-cyan-500/20 dark:bg-cyan-400/14 dark:text-cyan-400 dark:ring-cyan-400/20",
    icon: "text-cyan-600 dark:text-cyan-400",
    mark: "[--app-mark-color:var(--color-cyan-600)] dark:[--app-mark-color:var(--color-cyan-400)]",
  },
  pink: {
    badge:
      "bg-pink-500/12 text-pink-600 ring-pink-500/20 dark:bg-pink-400/14 dark:text-pink-400 dark:ring-pink-400/20",
    icon: "text-pink-600 dark:text-pink-400",
    mark: "[--app-mark-color:var(--color-pink-600)] dark:[--app-mark-color:var(--color-pink-400)]",
  },
  orange: {
    badge:
      "bg-orange-500/12 text-orange-600 ring-orange-500/20 dark:bg-orange-400/14 dark:text-orange-400 dark:ring-orange-400/20",
    icon: "text-orange-600 dark:text-orange-400",
    mark: "[--app-mark-color:var(--color-orange-600)] dark:[--app-mark-color:var(--color-orange-400)]",
  },
  indigo: {
    badge:
      "bg-indigo-500/12 text-indigo-600 ring-indigo-500/20 dark:bg-indigo-400/14 dark:text-indigo-400 dark:ring-indigo-400/20",
    icon: "text-indigo-600 dark:text-indigo-400",
    mark: "[--app-mark-color:var(--color-indigo-600)] dark:[--app-mark-color:var(--color-indigo-400)]",
  },
  teal: {
    badge:
      "bg-teal-500/12 text-teal-600 ring-teal-500/20 dark:bg-teal-400/14 dark:text-teal-400 dark:ring-teal-400/20",
    icon: "text-teal-600 dark:text-teal-400",
    mark: "[--app-mark-color:var(--color-teal-600)] dark:[--app-mark-color:var(--color-teal-400)]",
  },
  red: {
    badge:
      "bg-red-500/12 text-red-600 ring-red-500/20 dark:bg-red-400/14 dark:text-red-400 dark:ring-red-400/20",
    icon: "text-red-600 dark:text-red-400",
    mark: "[--app-mark-color:var(--color-red-600)] dark:[--app-mark-color:var(--color-red-400)]",
  },
  lime: {
    badge:
      "bg-lime-500/12 text-lime-600 ring-lime-500/20 dark:bg-lime-400/14 dark:text-lime-400 dark:ring-lime-400/20",
    icon: "text-lime-600 dark:text-lime-400",
    mark: "[--app-mark-color:var(--color-lime-600)] dark:[--app-mark-color:var(--color-lime-400)]",
  },
  sky: {
    badge:
      "bg-sky-500/12 text-sky-600 ring-sky-500/20 dark:bg-sky-400/14 dark:text-sky-400 dark:ring-sky-400/20",
    icon: "text-sky-600 dark:text-sky-400",
    mark: "[--app-mark-color:var(--color-sky-600)] dark:[--app-mark-color:var(--color-sky-400)]",
  },
  fuchsia: {
    badge:
      "bg-fuchsia-500/12 text-fuchsia-600 ring-fuchsia-500/20 dark:bg-fuchsia-400/14 dark:text-fuchsia-400 dark:ring-fuchsia-400/20",
    icon: "text-fuchsia-600 dark:text-fuchsia-400",
    mark: "[--app-mark-color:var(--color-fuchsia-600)] dark:[--app-mark-color:var(--color-fuchsia-400)]",
  },
  slate: {
    badge:
      "bg-slate-500/12 text-slate-600 ring-slate-500/20 dark:bg-slate-400/14 dark:text-slate-400 dark:ring-slate-400/20",
    icon: "text-slate-600 dark:text-slate-400",
    mark: "[--app-mark-color:var(--color-slate-600)] dark:[--app-mark-color:var(--color-slate-400)]",
  },
  neutral: {
    badge: "bg-sidebar-row-hover text-sidebar-muted-foreground ring-border/50",
    icon: "text-sidebar-muted-foreground",
    mark: "[--app-mark-color:var(--muted-foreground)]",
  },
} satisfies Record<string, AppIconToneClasses>;

export function appIconTone(entry: AppArtwork): AppIconToneClasses {
  const key = APP_ICON_TONES[resolveAppIconKey(entry.icon, entry.appId)];
  return key ? tones[key] : tones.neutral;
}

const labsArtwork = new Map([
  ["mail-2", new URL("./artwork/mail.svg", import.meta.url).href],
  ["mail", new URL("./artwork/mail.svg", import.meta.url).href],
  ["calendar-2", new URL("./artwork/calendar.svg", import.meta.url).href],
  ["calendar", new URL("./artwork/calendar.svg", import.meta.url).href],
  ["content-2", new URL("./artwork/docs.svg", import.meta.url).href],
  ["content", new URL("./artwork/docs.svg", import.meta.url).href],
  ["slack-2", new URL("./artwork/team-chat.svg", import.meta.url).href],
  ["team-chat", new URL("./artwork/team-chat.svg", import.meta.url).href],
  ["clips", new URL("./artwork/clips.svg", import.meta.url).href],
  ["design", new URL("./artwork/design.svg", import.meta.url).href],
  ["tasks-2", new URL("./artwork/tasks.svg", import.meta.url).href],
  ["tasks", new URL("./artwork/tasks.svg", import.meta.url).href],
  ["merge-2", new URL("./artwork/merge.svg", import.meta.url).href],
  ["merge", new URL("./artwork/merge.svg", import.meta.url).href],
  ["analytics-2", new URL("./artwork/analytics.svg", import.meta.url).href],
  ["analytics", new URL("./artwork/analytics.svg", import.meta.url).href],
  ["meeting-notes-2", new URL("./artwork/meetings.svg", import.meta.url).href],
  ["meeting-notes", new URL("./artwork/meetings.svg", import.meta.url).href],
  ["voice-2", new URL("./artwork/dictation.svg", import.meta.url).href],
  ["voice", new URL("./artwork/dictation.svg", import.meta.url).href],
  ["decks-2", new URL("./artwork/decks.svg", import.meta.url).href],
  ["slides", new URL("./artwork/decks.svg", import.meta.url).href],
  ["brain-2", new URL("./artwork/brain.svg", import.meta.url).href],
  ["brain", new URL("./artwork/brain.svg", import.meta.url).href],
  ["forms-2", new URL("./artwork/forms.svg", import.meta.url).href],
  ["forms", new URL("./artwork/forms.svg", import.meta.url).href],
]);
export function workspaceAppArtwork(id: string) {
  return labsArtwork.get(id);
}
type AppArtwork = Pick<ShellAppEntry, "workspaceId" | "appId" | "catalogId" | "icon"> & {
  readonly artwork?: string | undefined;
};
function artworkFor(entry: AppArtwork) {
  if (entry.artwork) return entry.artwork;
  return entry.workspaceId === LABS_WORKSPACE_ID
    ? workspaceAppArtwork(entry.catalogId ?? entry.appId)
    : connectedAppArtwork(entry.icon, entry.catalogId ?? entry.appId);
}

export function AppIcon({
  entry,
  size = 18,
  stroke = 1.7,
  className,
}: {
  entry: AppArtwork;
  size?: number | undefined;
  stroke?: number | undefined;
  className?: string | undefined;
}) {
  const artwork = artworkFor(entry);
  if (artwork)
    return (
      <img
        alt=""
        src={artwork}
        data-app-icon={resolveAppIconKey(entry.icon, entry.appId)}
        width={size}
        height={size}
        className={["shrink-0 object-contain", className].filter(Boolean).join(" ")}
      />
    );

  const key = resolveAppIconKey(entry.icon, entry.appId);
  const Icon = icons[key as keyof typeof icons] ?? IconApps;
  return (
    <Icon
      aria-hidden="true"
      size={size}
      stroke={stroke}
      className={className}
      data-app-icon={key}
    />
  );
}

export function AppIconBadge({
  entry,
  size = "sm",
  className,
}: {
  entry: ShellAppEntry;
  size?: "sm" | "md" | undefined;
  className?: string | undefined;
}) {
  const artwork = artworkFor(entry);
  if (artwork)
    return (
      <img
        alt=""
        src={artwork}
        data-app-icon={resolveAppIconKey(entry.icon, entry.appId)}
        width={size === "md" ? 32 : 20}
        height={size === "md" ? 32 : 20}
        className={["shrink-0 object-contain", className].filter(Boolean).join(" ")}
      />
    );

  const tone = appIconTone(entry);
  const frameClass =
    size === "md"
      ? "size-8 rounded-lg ring-1 ring-inset"
      : "size-5 rounded-[5px] ring-1 ring-inset";
  const iconSize = size === "md" ? 16 : 13;
  return (
    <span
      className={["flex shrink-0 items-center justify-center", frameClass, tone.badge, className]
        .filter(Boolean)
        .join(" ")}
    >
      <AppIcon entry={entry} size={iconSize} stroke={1.85} />
    </span>
  );
}

/** Dispatch MVP app-mark sizes: tile px -> corner radius, glyph px and glyph stroke. */
export const APP_MARK_SIZES = {
  14: { radius: 4, glyph: 9, stroke: 2 },
  18: { radius: 5, glyph: 11, stroke: 2 },
  22: { radius: 6, glyph: 13, stroke: 2 },
  28: { radius: 7, glyph: 15, stroke: 1.75 },
  44: { radius: 11, glyph: 22, stroke: 1.6 },
} as const;

export type AppMarkSize = keyof typeof APP_MARK_SIZES;

/**
 * The tinted app tile: glyph in the app colour on a 15% tint of it over --card, with a 35% inset
 * ring. 14 for chips and inline tags, 18 for rows, 22 for the rail and pane header, 28 for the
 * home grid, 44 for empty states. `color` overrides the tone picked from the icon key.
 */
export function AppMark({
  entry,
  size = 18,
  color,
  framed = true,
  className,
}: {
  entry: AppArtwork;
  size?: AppMarkSize | undefined;
  color?: string | undefined;
  framed?: boolean | undefined;
  className?: string | undefined;
}) {
  const artwork = artworkFor(entry);
  if (artwork)
    return (
      <img
        alt=""
        src={artwork}
        data-app-icon={resolveAppIconKey(entry.icon, entry.appId)}
        width={size}
        height={size}
        className={["shrink-0 object-contain", className].filter(Boolean).join(" ")}
      />
    );

  const spec = APP_MARK_SIZES[size];
  const style: CSSProperties & Record<"--app-mark-color", string | undefined> = {
    width: size,
    height: size,
    borderRadius: spec.radius,
    "--app-mark-color": color,
  };
  return (
    <span
      data-app-mark={size}
      style={style}
      className={[
        "inline-flex shrink-0 items-center justify-center text-(--app-mark-color)",
        framed &&
          "bg-[color-mix(in_srgb,var(--app-mark-color)_15%,var(--card))] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--app-mark-color)_35%,var(--card))]",
        color ? "" : appIconTone(entry).mark,
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      <AppIcon entry={entry} size={spec.glyph} stroke={spec.stroke} />
    </span>
  );
}
