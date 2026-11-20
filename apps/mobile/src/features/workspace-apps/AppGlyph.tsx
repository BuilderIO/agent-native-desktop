import IconApps from "@tabler/icons-react-native/IconApps";
import IconCalendar from "@tabler/icons-react-native/IconCalendar";
import IconChartBar from "@tabler/icons-react-native/IconChartBar";
import IconChecklist from "@tabler/icons-react-native/IconChecklist";
import IconFile from "@tabler/icons-react-native/IconFile";
import IconMail from "@tabler/icons-react-native/IconMail";
import IconMessages from "@tabler/icons-react-native/IconMessages";
import IconMicrophone from "@tabler/icons-react-native/IconMicrophone";
import IconNotes from "@tabler/icons-react-native/IconNotes";
import IconPresentation from "@tabler/icons-react-native/IconPresentation";
import IconUsers from "@tabler/icons-react-native/IconUsers";
import IconVideo from "@tabler/icons-react-native/IconVideo";

import { useControlTheme } from "../../components/ui/useControlTheme";

// The same Tabler glyphs the desktop app rail uses, keyed by the catalog's icon names.
const glyphs = {
  users: IconUsers,
  microphone: IconMicrophone,
  notes: IconNotes,
  checklist: IconChecklist,
  "chart-bar": IconChartBar,
  mail: IconMail,
  calendar: IconCalendar,
  file: IconFile,
  presentation: IconPresentation,
  video: IconVideo,
  messages: IconMessages,
} as const;

export function AppGlyph(props: { readonly icon?: string; readonly size: number }) {
  const { colors } = useControlTheme();
  const Glyph = glyphs[props.icon as keyof typeof glyphs] ?? IconApps;
  return <Glyph size={props.size} strokeWidth={1.7} stroke={colors["--color-foreground"]} />;
}
