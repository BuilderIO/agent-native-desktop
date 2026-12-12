import {
  BracesIcon,
  TerminalIcon,
  FilePenLineIcon,
  ImageDownIcon,
  NetworkIcon,
  PaletteIcon,
  PenToolIcon,
  WorkflowIcon,
  type LucideIcon,
} from "lucide-react";
import { cn } from "~/lib/utils";

const artwork: Readonly<Record<string, readonly [LucideIcon, string]>> = {
  t3: [TerminalIcon, "from-indigo-500 to-violet-700"],
  mermaid: [WorkflowIcon, "from-pink-400 to-rose-600"],
  squoosh: [ImageDownIcon, "from-fuchsia-500 to-pink-600"],
  jsoncrack: [BracesIcon, "from-sky-500 to-blue-700"],
  stackedit: [FilePenLineIcon, "from-slate-500 to-slate-800"],
  svgedit: [PenToolIcon, "from-amber-400 to-orange-600"],
  jspaint: [PaletteIcon, "from-teal-400 to-emerald-700"],
  graphviz: [NetworkIcon, "from-indigo-400 to-violet-700"],
};

export function OpenAppIcon({ id, small }: { readonly id: string; readonly small: boolean }) {
  const art = artwork[id];
  if (!art) return null;
  const [Icon, color] = art;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid shrink-0 place-items-center bg-linear-to-br text-white shadow-xs",
        color,
        small ? "size-[22px] rounded-md" : "size-11 rounded-xl",
      )}
    >
      <Icon className={small ? "size-3.5" : "size-6"} />
    </span>
  );
}
