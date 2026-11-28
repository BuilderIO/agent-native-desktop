import IconApps from "@tabler/icons-react-native/IconApps";
import IconBolt from "@tabler/icons-react-native/IconBolt";
import IconBrain from "@tabler/icons-react-native/IconBrain";
import IconCalendar from "@tabler/icons-react-native/IconCalendar";
import IconCalendarTime from "@tabler/icons-react-native/IconCalendarTime";
import IconChartBar from "@tabler/icons-react-native/IconChartBar";
import IconChartLine from "@tabler/icons-react-native/IconChartLine";
import IconChecklist from "@tabler/icons-react-native/IconChecklist";
import IconFile from "@tabler/icons-react-native/IconFile";
import IconForms from "@tabler/icons-react-native/IconForms";
import IconHash from "@tabler/icons-react-native/IconHash";
import IconMail from "@tabler/icons-react-native/IconMail";
import IconMessages from "@tabler/icons-react-native/IconMessages";
import IconMicrophone from "@tabler/icons-react-native/IconMicrophone";
import IconNotes from "@tabler/icons-react-native/IconNotes";
import IconPalette from "@tabler/icons-react-native/IconPalette";
import IconPresentation from "@tabler/icons-react-native/IconPresentation";
import IconShare from "@tabler/icons-react-native/IconShare";
import IconTable from "@tabler/icons-react-native/IconTable";
import IconUsers from "@tabler/icons-react-native/IconUsers";
import IconVideo from "@tabler/icons-react-native/IconVideo";
import { View } from "react-native";

import { useControlTheme } from "../../components/ui/useControlTheme";

// The same Tabler glyphs the desktop app rail uses, keyed by the catalog's icon names.
const glyphs = {
  apps: IconApps,
  bolt: IconBolt,
  brain: IconBrain,
  calendar: IconCalendar,
  "calendar-time": IconCalendarTime,
  "chart-bar": IconChartBar,
  "chart-line": IconChartLine,
  checklist: IconChecklist,
  file: IconFile,
  forms: IconForms,
  hash: IconHash,
  mail: IconMail,
  messages: IconMessages,
  microphone: IconMicrophone,
  notes: IconNotes,
  palette: IconPalette,
  presentation: IconPresentation,
  share: IconShare,
  table: IconTable,
  users: IconUsers,
  video: IconVideo,
} as const;

type AccentPair = {
  readonly darkFg: string;
  readonly lightFg: string;
  readonly bg: string;
};

const APP_ACCENTS: Readonly<Record<keyof typeof glyphs, AccentPair>> = {
  apps: { darkFg: "#94a3b8", lightFg: "#475569", bg: "rgba(100, 116, 139, 0.16)" },
  bolt: { darkFg: "#fbbf24", lightFg: "#d97706", bg: "rgba(245, 158, 11, 0.16)" },
  brain: { darkFg: "#818cf8", lightFg: "#4f46e5", bg: "rgba(99, 102, 241, 0.16)" },
  mail: { darkFg: "#60a5fa", lightFg: "#2563eb", bg: "rgba(59, 130, 246, 0.16)" },
  calendar: { darkFg: "#fb7185", lightFg: "#e11d48", bg: "rgba(244, 63, 94, 0.16)" },
  "calendar-time": { darkFg: "#fb7185", lightFg: "#e11d48", bg: "rgba(244, 63, 94, 0.16)" },
  checklist: { darkFg: "#c084fc", lightFg: "#7c3aed", bg: "rgba(168, 85, 247, 0.16)" },
  notes: { darkFg: "#fbbf24", lightFg: "#d97706", bg: "rgba(245, 158, 11, 0.16)" },
  users: { darkFg: "#34d399", lightFg: "#059669", bg: "rgba(16, 185, 129, 0.16)" },
  "chart-bar": { darkFg: "#22d3ee", lightFg: "#0891b2", bg: "rgba(6, 182, 212, 0.16)" },
  "chart-line": { darkFg: "#22d3ee", lightFg: "#0891b2", bg: "rgba(6, 182, 212, 0.16)" },
  forms: { darkFg: "#2dd4bf", lightFg: "#0d9488", bg: "rgba(20, 184, 166, 0.16)" },
  hash: { darkFg: "#c084fc", lightFg: "#7c3aed", bg: "rgba(168, 85, 247, 0.16)" },
  palette: { darkFg: "#f472b6", lightFg: "#db2777", bg: "rgba(236, 72, 153, 0.16)" },
  share: { darkFg: "#c084fc", lightFg: "#7c3aed", bg: "rgba(168, 85, 247, 0.16)" },
  table: { darkFg: "#34d399", lightFg: "#059669", bg: "rgba(16, 185, 129, 0.16)" },
  video: { darkFg: "#f472b6", lightFg: "#db2777", bg: "rgba(236, 72, 153, 0.16)" },
  presentation: { darkFg: "#fb923c", lightFg: "#ea580c", bg: "rgba(249, 115, 22, 0.16)" },
  messages: { darkFg: "#818cf8", lightFg: "#4f46e5", bg: "rgba(99, 102, 241, 0.16)" },
  microphone: { darkFg: "#f87171", lightFg: "#dc2626", bg: "rgba(239, 68, 68, 0.16)" },
  file: { darkFg: "#94a3b8", lightFg: "#475569", bg: "rgba(100, 116, 139, 0.16)" },
};

export function AppGlyph(props: {
  readonly icon?: string;
  readonly size: number;
  readonly variant?: "plain" | "badge";
  readonly badgeSize?: number;
}) {
  const { colors, colorScheme } = useControlTheme();
  const key = props.icon as keyof typeof glyphs | undefined;
  const Glyph = (key ? glyphs[key] : undefined) ?? IconApps;
  const accent = key ? APP_ACCENTS[key] : undefined;
  const stroke = accent
    ? colorScheme === "dark"
      ? accent.darkFg
      : accent.lightFg
    : colors["--color-foreground"];

  if (props.variant === "badge") {
    const box = props.badgeSize ?? Math.round(props.size * 1.65);
    const radius = Math.round(box * 0.28);
    return (
      <View
        className="items-center justify-center"
        style={{
          width: box,
          height: box,
          borderRadius: radius,
          borderCurve: "continuous",
          backgroundColor: accent ? accent.bg : colors["--color-subtle"],
        }}
      >
        <Glyph size={props.size} strokeWidth={1.85} stroke={stroke} />
      </View>
    );
  }

  return <Glyph size={props.size} strokeWidth={1.75} stroke={stroke} />;
}
