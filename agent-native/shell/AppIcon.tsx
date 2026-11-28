import {
  IconUsers,
  IconMicrophone,
  IconNotes,
  IconChecklist,
  IconChartBar,
  IconMail,
  IconCalendar,
  IconFile,
  IconApps,
  IconPalette,
  IconPresentation,
  IconShare,
  IconVideo,
  IconForms,
  IconHash,
  IconTable,
  IconMessages,
  IconCalendarTime,
  IconBrain,
  IconBolt,
  IconChartLine,
} from "@tabler/icons-react";
import type { ShellAppEntry } from "./appProfile";

const icons = {
  users: IconUsers,
  microphone: IconMicrophone,
  notes: IconNotes,
  checklist: IconChecklist,
  "chart-bar": IconChartBar,
  mail: IconMail,
  calendar: IconCalendar,
  file: IconFile,
  palette: IconPalette,
  presentation: IconPresentation,
  share: IconShare,
  video: IconVideo,
  forms: IconForms,
  hash: IconHash,
  table: IconTable,
  messages: IconMessages,
  "calendar-time": IconCalendarTime,
  brain: IconBrain,
  bolt: IconBolt,
  "chart-line": IconChartLine,
};

interface AppIconTone {
  readonly badge: string;
  readonly icon: string;
}

const tones = {
  blue: {
    badge:
      "bg-blue-500/12 text-blue-600 ring-blue-500/20 dark:bg-blue-400/14 dark:text-blue-400 dark:ring-blue-400/20",
    icon: "text-blue-600 dark:text-blue-400",
  },
  rose: {
    badge:
      "bg-rose-500/12 text-rose-600 ring-rose-500/20 dark:bg-rose-400/14 dark:text-rose-400 dark:ring-rose-400/20",
    icon: "text-rose-600 dark:text-rose-400",
  },
  amber: {
    badge:
      "bg-amber-500/12 text-amber-600 ring-amber-500/20 dark:bg-amber-400/14 dark:text-amber-400 dark:ring-amber-400/20",
    icon: "text-amber-600 dark:text-amber-400",
  },
  emerald: {
    badge:
      "bg-emerald-500/12 text-emerald-600 ring-emerald-500/20 dark:bg-emerald-400/14 dark:text-emerald-400 dark:ring-emerald-400/20",
    icon: "text-emerald-600 dark:text-emerald-400",
  },
  violet: {
    badge:
      "bg-violet-500/12 text-violet-600 ring-violet-500/20 dark:bg-violet-400/14 dark:text-violet-400 dark:ring-violet-400/20",
    icon: "text-violet-600 dark:text-violet-400",
  },
  cyan: {
    badge:
      "bg-cyan-500/12 text-cyan-600 ring-cyan-500/20 dark:bg-cyan-400/14 dark:text-cyan-400 dark:ring-cyan-400/20",
    icon: "text-cyan-600 dark:text-cyan-400",
  },
  pink: {
    badge:
      "bg-pink-500/12 text-pink-600 ring-pink-500/20 dark:bg-pink-400/14 dark:text-pink-400 dark:ring-pink-400/20",
    icon: "text-pink-600 dark:text-pink-400",
  },
  orange: {
    badge:
      "bg-orange-500/12 text-orange-600 ring-orange-500/20 dark:bg-orange-400/14 dark:text-orange-400 dark:ring-orange-400/20",
    icon: "text-orange-600 dark:text-orange-400",
  },
  indigo: {
    badge:
      "bg-indigo-500/12 text-indigo-600 ring-indigo-500/20 dark:bg-indigo-400/14 dark:text-indigo-400 dark:ring-indigo-400/20",
    icon: "text-indigo-600 dark:text-indigo-400",
  },
  teal: {
    badge:
      "bg-teal-500/12 text-teal-600 ring-teal-500/20 dark:bg-teal-400/14 dark:text-teal-400 dark:ring-teal-400/20",
    icon: "text-teal-600 dark:text-teal-400",
  },
  neutral: {
    badge: "bg-sidebar-row-hover text-sidebar-muted-foreground ring-border/50",
    icon: "text-sidebar-muted-foreground",
  },
} satisfies Record<string, AppIconTone>;

const iconToneByKey: Readonly<Record<string, keyof typeof tones>> = {
  mail: "blue",
  calendar: "rose",
  "calendar-time": "rose",
  notes: "amber",
  file: "amber",
  checklist: "emerald",
  table: "emerald",
  presentation: "violet",
  brain: "indigo",
  "chart-bar": "cyan",
  "chart-line": "cyan",
  palette: "pink",
  video: "orange",
  microphone: "orange",
  forms: "teal",
  hash: "violet",
  messages: "indigo",
  users: "teal",
  share: "violet",
  bolt: "amber",
};

export function appIconTone(entry: ShellAppEntry): AppIconTone {
  const key = entry.icon ? iconToneByKey[entry.icon] : undefined;
  return key ? tones[key] : tones.neutral;
}

export function AppIcon({
  entry,
  size = 18,
  stroke = 1.7,
  className,
}: {
  entry: ShellAppEntry;
  size?: number | undefined;
  stroke?: number | undefined;
  className?: string | undefined;
}) {
  const Icon = icons[entry.icon as keyof typeof icons] ?? IconApps;
  return (
    <Icon
      aria-hidden="true"
      size={size}
      stroke={stroke}
      className={className}
      data-app-icon={entry.icon ?? "apps"}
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
