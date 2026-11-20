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
  table: IconTable,
  messages: IconMessages,
  "calendar-time": IconCalendarTime,
  brain: IconBrain,
  bolt: IconBolt,
  "chart-line": IconChartLine,
};
export function AppIcon({ entry }: { entry: ShellAppEntry }) {
  const Icon = icons[entry.icon as keyof typeof icons] ?? IconApps;
  return <Icon aria-hidden="true" size={18} stroke={1.7} data-app-icon={entry.icon ?? "apps"} />;
}
