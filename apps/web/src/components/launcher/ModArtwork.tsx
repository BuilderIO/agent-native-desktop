import { descriptionFor } from "./storeDescriptions";
import { msg } from "gt-react";
import { m, type MessageResolver } from "~/i18n/messages";
import { galleryImages } from "./StoreGallery";
import custom from "./icons/mods/custom.svg";

const artwork = import.meta.glob<string>("./mod-promo/*.{svg,webp}", {
  eager: true,
  query: "?url",
  import: "default",
});

const summaries = new Map([
  ["excalidraw-dark", msg("Keep ink and photo colors true.")],
  ["excalidraw-code", msg("Draw code with syntax highlighting.")],
  ["simple-sidebar", msg("Keep chats in order as agents finish.")],
  ["browser-element-picker", msg("Attach page elements to chat.")],
  ["agent-inbox", msg("Find chats that need a response.")],
  ["figcraft-classic", msg("Move labeled tools above the canvas.")],
  ["photocraft-history", msg("Slide across your canvas to compare edits.")],
  ["pdfcraft-ocr", msg("Choose which scanned words to replace.")],
  ["hyperframes-narration", msg("Replace a caption and its audio together.")],
  ["squoosh-batch", msg("Compress several images and save each JPEG.")],
  ["super-productivity-focus3", msg("Pin three tasks for today and fold the rest away.")],
  ["super-productivity-alltasks", msg("Search tasks across all your projects.")],
  ["super-productivity-freshstart", msg("Reschedule overdue tasks without moving deadlines.")],
  ["opencode-review", msg("Mark a file reviewed and jump to the next diff.")],
  ["posthog-dense", msg("Fit more charts on each dashboard.")],
  ["calendar-focus-blocks", msg("Block focus time")],
  ["calendar-meeting-briefs", msg("Prepare a private brief from an event.")],
  ["calendar-conflict-preview", msg("Check overlaps and try a different time.")],
  ["meetings-to-tasks", msg("Review action items as proposed tasks.")],
  ["mail-priority-inbox", msg("Show important conversations first.")],
  ["mail-split-pane", msg("Read mail beside your inbox.")],
  ["mail-compose-dock", msg("Write a draft while browsing your inbox.")],
  ["mail-unanswered-questions", msg("Spot questions your draft hasn’t answered.")],
  ["content-promise-checklist", msg("Turn promises in your note into a checklist.")],
  ["local-assistant-mentions", msg("Mention an assistant in a Docs comment.")],
  ["figcraft-comments", msg("Start a discussion anywhere on the canvas.")],
  ["photocraft-comments", msg("Leave a note on the selected layer.")],
  ["original-tabs", msg("Open each file in its own launcher tab.")],
  ["independent-theme", msg("Match the launcher’s light or dark theme.")],
  ["agent-mentions", msg("Ask an assistant in a comment.")],
  ["alignment-grid", msg("Line up objects on an adjustable grid.")],
  ["layout-guides", msg("Check margins and columns on the canvas.")],
  ["device-frame", msg("Preview your layout inside a device frame.")],
  ["merge-review-draft-tray", msg("Find unsent review comments by file.")],
  ["agent-native-git:ask-agent", msg("Ask about a selected line or block of changes.")],
  ["agent-native-git:review-since", msg("See what changed since your last review.")],
  ["agent-native-git:review-progress", msg("Track reviewed files and spot new edits.")],
  ["appflowy-assistant", msg("Ask about selected text on a page.")],
  ["dbeaver-assistant", msg("Ask about selected SQL without running it.")],
  ["mailspring-palette", msg("Find mail commands from your keyboard.")],
  ["mailspring-agents", msg("Let local agents read mail without sending it.")],
  ["blender-comments", msg("Discuss a selected object in your scene.")],
  [
    "zed-agent-tasks",
    msg("Hand off selected code or files to an assistant from Zed's task runner."),
  ],
  [
    "zed-quiet-defaults",
    msg("Hide the minimap, disable telemetry and enable autosave, format on save and Git tabs."),
  ],
  [
    "ghostty-assistant-handoff",
    msg("Capture terminal scrollback or screen output for an assistant with Cmd+Shift+A."),
  ],
  [
    "ghostty-macos-comfort",
    msg("Use Option as Alt, copy-on-select, balanced padding and the Ctrl+` quick terminal."),
  ],
]);

// Scope captures of app-specific tools to the app shown in the frame.
const nativeKeys = new Map([
  ["opencode", "opencode-review"],
  ["posthog", "posthog-dense"],
  ["appflowy:assistant", "appflowy-assistant"],
  ["dbeaver:assistant", "dbeaver-assistant"],
  ["blender:agent-native-studio", "blender-comments"],
  ["mailspring:keyboard-palette", "mailspring-palette"],
  ["mailspring:local-agents", "mailspring-agents"],
  ["zed:agent-tasks", "zed-agent-tasks"],
  ["zed:quiet-defaults", "zed-quiet-defaults"],
  ["ghostty:assistant-handoff", "ghostty-assistant-handoff"],
  ["ghostty:macos-comfort", "ghostty-macos-comfort"],
]);

function keyFor(id: string) {
  const native = nativeKeys.get(id);
  if (native) return native;
  if (summaries.has(id) || Object.hasOwn(artwork, "./mod-promo/" + id + ".svg")) return id;
  const [app, tool, extra] = id.split(":");
  if (!app || extra !== undefined) return undefined;
  if (tool === "agent-mentions" && (app === "figcraft" || app === "photocraft")) return tool;
  if (tool === "independent-theme") return tool;
  if (app === "figcraft" && tool === "original-tabs") return tool;
  if (tool === "alignment-grid" || tool === "layout-guides" || tool === "device-frame") return tool;
  return undefined;
}

export function modDescription(id: string) {
  return descriptionFor(keyFor(id) ?? id);
}

export function modSummary(id: string, resolve: MessageResolver = m) {
  const summary = summaries.get(keyFor(id) ?? "");
  return summary ? resolve(summary) : undefined;
}

// Only these specific frames in the app gallery show the feature enabled.
// Other entries can include a stock control, an illustration or an unrelated app view.
const galleryFrames = new Map<string, readonly [string, ...number[]]>([
  ["browser-element-picker", ["browser-element-picker", 0, 1]],
  ["excalidraw-code", ["excalidraw-code", 1]],
  ["figcraft-classic", ["figcraft-classic", 1]],
  ["photocraft-history", ["photocraft-history", 1]],
  ["hyperframes-narration", ["hyperframes-narration", 1]],
  ["pdfcraft-ocr", ["pdfcraft-ocr", 1]],
  ["squoosh-batch", ["squoosh-batch", 1]],
  ["super-productivity-focus3", ["super-productivity-focus3", 1]],
  ["super-productivity-alltasks", ["super-productivity-alltasks", 1]],
  ["super-productivity-freshstart", ["super-productivity-freshstart", 1]],
  ["photocraft-comments", ["photocraft-comments", 0]],
  ["figcraft-comments", ["figcraft-comments", 0]],
  ["mail-priority-inbox", ["mail-priority-inbox", 1]],
  ["mail-split-pane", ["mail-2", 2]],
  ["mail-compose-dock", ["mail-compose-dock", 1]],
  ["mail-unanswered-questions", ["mail-unanswered-questions", 1]],
  ["calendar-conflict-preview", ["calendar-conflict-preview", 1]],
  ["merge-review-draft-tray", ["merge-review-draft-tray", 1]],
  ["mailspring-palette", ["mailspring", 1]],
  ["local-assistant-mentions", ["local-assistant-mentions", 0]],
]);

export function modImages(id: string): readonly string[] {
  const key = keyFor(id);
  if (!key || (key === "alignment-grid" && id.includes(":") && !id.startsWith("figcraft:")))
    return [];
  if (id === "figcraft:agent-mentions") return galleryImages("figcraft-mentions") ?? [];
  if (id === "photocraft:agent-mentions") return galleryImages("photocraft-mentions") ?? [];
  const [gallery, ...indices] = galleryFrames.get(key) ?? [];
  const frames = gallery ? galleryImages(gallery) : undefined;
  const base = "./mod-promo/" + key.replace(":", "-");
  const shots = [artwork[base + "-1.webp"], artwork[base + "-2.webp"]];
  const images = [...indices.map((index) => frames?.[index]), ...shots].filter(
    (src): src is string => !!src,
  );
  // Lead with the feature in use, before the empty composer or setup view.
  switch (key) {
    case "excalidraw-dark":
    case "photocraft-comments":
    case "figcraft-comments":
    case "mail-compose-dock":
    case "mail-priority-inbox":
    case "mail-split-pane":
      return images.reverse();
    default:
      return images;
  }
}

export function ModArtwork({
  id,
  small = false,
}: {
  readonly id: string;
  readonly small?: boolean;
}) {
  const key = keyFor(id);
  const icon = key && artwork["./mod-promo/" + key.replace(":", "-") + ".svg"];
  return (
    <img
      alt=""
      width={64}
      height={64}
      className={small ? "size-11 shrink-0 rounded-xl" : "size-16 shrink-0 rounded-2xl"}
      src={icon || custom}
    />
  );
}
