import { editorPatchIntents } from "@agent-native/shell/editorSources";
import { msg, useGT, useMessages } from "gt-react";
import {
  ApertureIcon,
  ArrowUpRightIcon,
  AudioLinesIcon,
  BracesIcon,
  BrushIcon,
  CropIcon,
  HighlighterIcon,
  InboxIcon,
  LayersIcon,
  ListChecksIcon,
  MoonIcon,
  PanelsTopLeftIcon,
  PictureInPicture2Icon,
  RefreshCwIcon,
  ScanLineIcon,
  ScanTextIcon,
  StarIcon,
  TableIcon,
} from "lucide-react";
import { Button } from "../ui/button";

const ideas = new Map(
  Object.entries({
    t3: [
      {
        name: msg("Needs You"),
        icon: InboxIcon,
        instructions:
          "Add a Needs You inbox for ordinary chats waiting on a question or approval across projects, including projects hidden by the current filter. Show the project, title and reason. Open the original chat to answer or review. Answering one question should leave other approvals visible. Dismiss only that reminder, show a hidden count and let me restore it. A newer request in the same chat must surface immediately. Never answer or approve for me.",
      },
      {
        name: msg("Waiting tabs"),
        icon: PictureInPicture2Icon,
        instructions:
          "In the parent browser panel show a strip of side chats waiting for my input on a browser tab. Show the site and the owning chat. Jump to the existing tab in its own session and let me return without losing unsaved input. Never copy pages or credentials across profiles. If this guest cannot access the tab, explain the missing capability instead of simulating it.",
      },
    ],
    figcraft: [
      {
        name: msg("Classic UI"),
        capture: "figcraft-classic" as const,
        patchSummary: msg(
          "Dock the tools in a top bar with Layers on the left and Design on the right, like classic Figma.",
        ),
        icon: PanelsTopLeftIcon,
        instructions: editorPatchIntents.figcraft,
      },
      {
        name: msg("Linked SVG refresh"),
        icon: RefreshCwIcon,
        instructions:
          "Let me refresh an imported SVG by picking a newer file. Preview changed paths beside my local color overrides. Match by stable IDs, let me resolve ambiguous matches and keep my fills. Apply the geometry changes as one undoable edit. Cancel must leave the design untouched.",
      },
      {
        name: msg("Missed variants"),
        icon: LayersIcon,
        instructions:
          "When editing related component variants, show a grid of unmatched layers and suggest renamed equivalents based on structure. Let me accept a renamed icon, skip lookalikes and undo the entire edit together. Preserve existing exact matches.",
      },
    ],
    photocraft: [
      {
        name: msg("History wipe"),
        capture: "photocraft-history" as const,
        patchSummary: msg("Drag a divider to compare the canvas with a pinned history state."),
        icon: ScanLineIcon,
        instructions: editorPatchIntents.photocraft,
      },
      {
        name: msg("Darkroom Layout"),
        patchSha256: "a49274dec89f3a7c32de9f5487e95bd1f9c9bb0d9c6abb97c3d752917f249bcc",
        patchSummary: msg(
          "Open on a Mac-style photo editor layout: Layers on the left, tools and Properties on the right, in graphite.",
        ),
        icon: ApertureIcon,
        instructions:
          "Add a Darkroom workspace and open on it once: Layers, Channels and Paths in a sidebar at the start edge, the tools in a column at the end edge with Properties beside them, and the canvas between. Pair it with a graphite Darkroom theme. Keep every tool, panel, shortcut and Window › Workspace choice working, so Essentials is one click away.",
      },
      {
        name: msg("Masked adjustment"),
        icon: BrushIcon,
        instructions:
          "Add a mask preview and edge brush to Layers so I can cool just the selected sky on a separate adjustment layer. Let me refine the mask before accepting, toggle the result, and undo the whole adjustment in one step. Preserve pixels outside the mask. Use local selection tools only, without uploading the image.",
      },
      {
        name: msg("Crop board"),
        icon: CropIcon,
        instructions:
          "Add square, vertical story and wide banner previews to Export As. Give each its own crop and safe margins. I should be able to move the subject in just one preview, undo that move and export all three sizes without modifying the layered master.",
      },
    ],
    pdfcraft: [
      {
        name: msg("Compare OCR"),
        capture: "pdfcraft-ocr" as const,
        patchSummary: msg(
          "Compare embedded text with a new scan and choose which regions to replace.",
        ),
        icon: ScanTextIcon,
        instructions: editorPatchIntents.pdfcraft,
      },
    ],
    hyperframes: [
      {
        name: msg("Linked narration"),
        capture: "hyperframes-narration" as const,
        patchSummary: msg("Audition a new take and replace a caption and its audio together."),
        icon: AudioLinesIcon,
        instructions: editorPatchIntents.hyperframes,
      },
    ],
    posthog: [
      {
        name: msg("Dense dashboards"),
        patchSummary: msg(
          "Show more charts on one screen with shorter rows and tighter gaps. Only this window changes.",
        ),
        icon: LayersIcon,
        instructions: editorPatchIntents.posthog,
      },
    ],
    opencode: [
      {
        name: msg("Review progress"),
        patchSummary: msg("Mark each changed file reviewed and jump to the next one."),
        icon: ListChecksIcon,
        instructions: editorPatchIntents.opencode,
      },
    ],
    squoosh: [
      {
        name: msg("Batch compression"),
        capture: "squoosh-batch" as const,
        patchSummary: msg("Compare sizes and download JPEGs from a batch of images."),
        icon: LayersIcon,
        instructions: editorPatchIntents.squoosh,
      },
    ],
    excalidraw: [
      {
        name: msg("Code window"),
        capture: "excalidraw-code" as const,
        patchSummary: msg(
          "Add editable code blocks with syntax colors and optional window controls.",
        ),
        icon: BracesIcon,
        instructions: editorPatchIntents.excalidraw,
      },
      {
        name: msg("Fixed Dark Mode"),
        patchSha256: "cf3d62a9ebd63572aa89f46911ba4369303957108a446e9b73776e65179ecd86",
        patchSummary: msg(
          "Follow Desktop’s theme with a true black canvas, keep images true to color, and show matching hex values in the color picker.",
        ),
        icon: MoonIcon,
        instructions:
          "Follow the host color scheme in the embedded editor. Flip the board with invert(100%) hue-rotate(180deg) so white becomes true black and images stay un-inverted. In dark mode the color picker hex input shows and accepts the displayed color. Preserve saved colors and exports.",
      },
      {
        name: msg("Editable tables"),
        icon: TableIcon,
        instructions:
          "Add editable tables with bound text and a row insert control. Wrap long cell text and reflow neighbors together. Test a 3 by 3 table, undo a row insertion and verify that stock Excalidraw can still read every cell after export.",
      },
      {
        name: msg("Highlight words"),
        icon: HighlighterIcon,
        instructions:
          "Let me highlight just a phrase inside a text box. Keep the highlight anchored to the words as I type before them or wrap across lines. Support undo and export while preserving stock-readable text.",
      },
    ],
    "super-productivity": [
      {
        name: msg("Daily Focus 3"),
        capture: "super-productivity-focus3" as const,
        patchSummary: msg(
          "Pin up to 3 Today tasks and fold the rest into a calm queue while keeping urgent items visible.",
        ),
        icon: StarIcon,
        instructions: editorPatchIntents["super-productivity"],
      },
      {
        name: msg("All Tasks"),
        capture: "super-productivity-alltasks" as const,
        patchSha256: "968e3d506a0742875fb12c54e8b189af58acc323cc51ee49b1aaa3b88159e692",
        patchSummary: msg(
          "See every task across Inbox, projects and backlog in one filterable master list.",
        ),
        icon: ListChecksIcon,
        instructions:
          "Add an All Tasks view in the left navigation that brings Inbox, every project and backlog tasks into one master list with Overdue, Deadlines, Today, Unscheduled and High Priority filter chips, project pills, search and one-click Plan Today.",
      },
      {
        name: msg("Overdue Fresh Start"),
        capture: "super-productivity-freshstart" as const,
        patchSha256: "8f598d5d909fa2ae74c3b04ba59638a56f0a90639a5b585f4bcb17d7fedebaaf",
        patchSummary: msg(
          "Reschedule soft-planned overdue tasks with explicit selection and Undo, leaving deadlines and repeats untouched.",
        ),
        icon: RefreshCwIcon,
        instructions:
          "Add a Fresh Start triage bar for overdue tasks that defaults bulk actions to soft-planned tasks only, never silently changes hard deadlines, scheduled times, reminders or repeat rules, lets me explicitly select tasks with clear counts and provides instant Undo.",
      },
    ],
  }),
);

export function editorPatchIdea(appId: string, sha256?: string) {
  const entries = ideas.get(appId) ?? [];
  if (sha256) {
    for (const idea of entries) {
      if ("patchSha256" in idea && idea.patchSha256 === sha256) return idea;
    }
  }
  for (const idea of entries) {
    if ("patchSummary" in idea && !("patchSha256" in idea)) return idea;
  }
  return null;
}

export function SourceModIdeas({
  appId,
  appName,
  onChoose,
}: {
  appId: string;
  appName: string;
  onChoose: (idea: { name: string; instructions: string }) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const options = ideas.get(appId);
  if (!options) return null;
  return (
    <section className="space-y-1">
      <h3 className="text-xs font-medium text-muted-foreground">{gt("Draft with agent")}</h3>
      {options.map(({ name, icon: Icon, instructions }) => (
        <Button
          key={instructions}
          size="compact"
          variant="ghost"
          className="w-full justify-start"
          onClick={() =>
            onChoose({
              name: m(name),
              // Draft rows use the first line of the prompt as their title.
              instructions: `${m(name)} · ${appName}\n\nEdit the local app source to implement this mod. ${instructions}\n\nFollow the workspace instructions, reuse native controls and keep unrelated changes intact. Leave the diff for my review. Do not commit, publish or deploy.`,
            })
          }
        >
          <Icon />
          <span className="ms-1 flex-1 truncate text-left">{m(name)}</span>
          <ArrowUpRightIcon className="text-muted-foreground" />
        </Button>
      ))}
    </section>
  );
}
