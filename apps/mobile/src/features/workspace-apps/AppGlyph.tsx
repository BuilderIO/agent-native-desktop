import { Image } from "expo-image";
import { workspaceGlyphArtwork } from "./launcherArtwork";
import IconActivity from "@tabler/icons-react-native/IconActivity";
import IconAlertTriangle from "@tabler/icons-react-native/IconAlertTriangle";
import IconApps from "@tabler/icons-react-native/IconApps";
import IconArrowsExchange from "@tabler/icons-react-native/IconArrowsExchange";
import IconArticle from "@tabler/icons-react-native/IconArticle";
import IconBolt from "@tabler/icons-react-native/IconBolt";
import IconBook from "@tabler/icons-react-native/IconBook";
import IconBrain from "@tabler/icons-react-native/IconBrain";
import IconBriefcase from "@tabler/icons-react-native/IconBriefcase";
import IconBulb from "@tabler/icons-react-native/IconBulb";
import IconCalendar from "@tabler/icons-react-native/IconCalendar";
import IconCalendarTime from "@tabler/icons-react-native/IconCalendarTime";
import IconChartBar from "@tabler/icons-react-native/IconChartBar";
import IconChartLine from "@tabler/icons-react-native/IconChartLine";
import IconChecklist from "@tabler/icons-react-native/IconChecklist";
import IconCompass from "@tabler/icons-react-native/IconCompass";
import IconCube from "@tabler/icons-react-native/IconCube";
import IconDiamond from "@tabler/icons-react-native/IconDiamond";
import IconFile from "@tabler/icons-react-native/IconFile";
import IconFilter from "@tabler/icons-react-native/IconFilter";
import IconFlag from "@tabler/icons-react-native/IconFlag";
import IconFlame from "@tabler/icons-react-native/IconFlame";
import IconForms from "@tabler/icons-react-native/IconForms";
import IconGauge from "@tabler/icons-react-native/IconGauge";
import IconGitMerge from "@tabler/icons-react-native/IconGitMerge";
import IconGitPullRequest from "@tabler/icons-react-native/IconGitPullRequest";
import IconHash from "@tabler/icons-react-native/IconHash";
import IconHeartbeat from "@tabler/icons-react-native/IconHeartbeat";
import IconHexagon from "@tabler/icons-react-native/IconHexagon";
import IconHistory from "@tabler/icons-react-native/IconHistory";
import IconLayoutGrid from "@tabler/icons-react-native/IconLayoutGrid";
import IconLeaf from "@tabler/icons-react-native/IconLeaf";
import IconLifebuoy from "@tabler/icons-react-native/IconLifebuoy";
import IconMail from "@tabler/icons-react-native/IconMail";
import IconMap from "@tabler/icons-react-native/IconMap";
import IconMessages from "@tabler/icons-react-native/IconMessages";
import IconMicrophone from "@tabler/icons-react-native/IconMicrophone";
import IconNotes from "@tabler/icons-react-native/IconNotes";
import IconPalette from "@tabler/icons-react-native/IconPalette";
import IconPhoneCall from "@tabler/icons-react-native/IconPhoneCall";
import IconPlanet from "@tabler/icons-react-native/IconPlanet";
import IconPresentation from "@tabler/icons-react-native/IconPresentation";
import IconPuzzle from "@tabler/icons-react-native/IconPuzzle";
import IconQrcode from "@tabler/icons-react-native/IconQrcode";
import IconRadar from "@tabler/icons-react-native/IconRadar";
import IconReceipt from "@tabler/icons-react-native/IconReceipt";
import IconRefresh from "@tabler/icons-react-native/IconRefresh";
import IconRocket from "@tabler/icons-react-native/IconRocket";
import IconSchool from "@tabler/icons-react-native/IconSchool";
import IconSend from "@tabler/icons-react-native/IconSend";
import IconShare from "@tabler/icons-react-native/IconShare";
import IconSignature from "@tabler/icons-react-native/IconSignature";
import IconSitemap from "@tabler/icons-react-native/IconSitemap";
import IconTable from "@tabler/icons-react-native/IconTable";
import IconTargetArrow from "@tabler/icons-react-native/IconTargetArrow";
import IconTrendingUp from "@tabler/icons-react-native/IconTrendingUp";
import IconTrophy from "@tabler/icons-react-native/IconTrophy";
import IconUsers from "@tabler/icons-react-native/IconUsers";
import IconVideo from "@tabler/icons-react-native/IconVideo";
import IconWand from "@tabler/icons-react-native/IconWand";
import IconWorld from "@tabler/icons-react-native/IconWorld";
import { View } from "react-native";

import {
  APP_ICON_TONES,
  resolveAppIconKey,
  type AppIconTone,
} from "@agent-native/shell/appIconKeys";
import { useControlTheme } from "../../components/ui/useControlTheme";

// The same Tabler glyphs the desktop app rail uses, keyed by the catalog's icon names.
const glyphs: Readonly<Record<string, GlyphComponent>> = {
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

type GlyphComponent = typeof IconApps;

type AccentPair = {
  readonly darkFg: string;
  readonly lightFg: string;
  readonly bg: string;
};

const TONE_ACCENTS: Readonly<Record<AppIconTone, AccentPair>> = {
  blue: { darkFg: "#60a5fa", lightFg: "#2563eb", bg: "rgba(59,130,246, 0.16)" },
  rose: { darkFg: "#fb7185", lightFg: "#e11d48", bg: "rgba(244,63,94, 0.16)" },
  amber: { darkFg: "#fbbf24", lightFg: "#d97706", bg: "rgba(245,158,11, 0.16)" },
  emerald: { darkFg: "#34d399", lightFg: "#059669", bg: "rgba(16,185,129, 0.16)" },
  violet: { darkFg: "#a78bfa", lightFg: "#7c3aed", bg: "rgba(139,92,246, 0.16)" },
  cyan: { darkFg: "#22d3ee", lightFg: "#0891b2", bg: "rgba(6,182,212, 0.16)" },
  pink: { darkFg: "#f472b6", lightFg: "#db2777", bg: "rgba(236,72,153, 0.16)" },
  orange: { darkFg: "#fb923c", lightFg: "#ea580c", bg: "rgba(249,115,22, 0.16)" },
  indigo: { darkFg: "#818cf8", lightFg: "#4f46e5", bg: "rgba(99,102,241, 0.16)" },
  teal: { darkFg: "#2dd4bf", lightFg: "#0d9488", bg: "rgba(20,184,166, 0.16)" },
  red: { darkFg: "#f87171", lightFg: "#dc2626", bg: "rgba(239,68,68, 0.16)" },
  lime: { darkFg: "#a3e635", lightFg: "#65a30d", bg: "rgba(132,204,22, 0.16)" },
  sky: { darkFg: "#38bdf8", lightFg: "#0284c7", bg: "rgba(14,165,233, 0.16)" },
  fuchsia: { darkFg: "#e879f9", lightFg: "#c026d3", bg: "rgba(217,70,239, 0.16)" },
  slate: { darkFg: "#94a3b8", lightFg: "#475569", bg: "rgba(100,116,139, 0.16)" },
};

export function AppGlyph(props: {
  readonly icon?: string;
  readonly size: number;
  readonly variant?: "plain" | "badge";
  readonly badgeSize?: number;
}) {
  const { colors, colorScheme } = useControlTheme();
  const key = resolveAppIconKey(props.icon, "app");
  const artwork = props.icon ? workspaceGlyphArtwork[props.icon] : undefined;
  if (artwork) {
    const size = props.badgeSize ?? Math.max(22, props.size);
    return (
      <Image
        source={artwork}
        accessibilityIgnoresInvertColors
        contentFit="contain"
        style={{ width: size, height: size }}
      />
    );
  }
  const Glyph = glyphs[key] ?? IconApps;
  const tone = APP_ICON_TONES[key];
  const accent = tone ? TONE_ACCENTS[tone] : undefined;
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
