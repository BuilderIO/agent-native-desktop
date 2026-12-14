import { msg, useGT, useMessages } from "gt-react";
import {
  ArrowUpRightIcon,
  AudioLinesIcon,
  BracesIcon,
  BrushIcon,
  CropIcon,
  HighlighterIcon,
  InboxIcon,
  LayersIcon,
  PanelsTopLeftIcon,
  PictureInPicture2Icon,
  RefreshCwIcon,
  ScanLineIcon,
  ScanTextIcon,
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
        name: msg("Classic tools"),
        patchSummary: msg("Move labeled tools above the canvas with flyouts that open below."),
        icon: PanelsTopLeftIcon,
        instructions:
          "Move the floating tools into a labeled toolbar above the canvas, with layers docked on the left and properties on the right. Reuse the existing tool actions and flyouts. Keep the selected artwork in place, preserve keyboard shortcuts and allow narrow windows without clipping. Verify that drawing a shape and undoing it still works.",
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
        patchSummary: msg("Drag a divider to compare the canvas with a pinned history state."),
        icon: ScanLineIcon,
        instructions:
          "Let me pin a History state or snapshot and drag a divider over the canvas to compare it with the live image. Align both sides through zoom and pan, including at 200%. Escape should exit comparison without changing history, layers, pixels or selection. Verify that Undo still reverses the last real edit.",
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
        patchSummary: msg(
          "Compare embedded text with a new scan and choose which regions to replace.",
        ),
        icon: ScanTextIcon,
        instructions:
          "In OCR Verify, let me compare a scan’s embedded text with fresh local OCR. Highlight each mismatch without covering the scan. Show both readings side by side and let me keep or replace each region. Apply the selected replacements in one undoable edit. On a synthetic scan, keep one region, replace another, then save and reopen. Check that the image stays intact and search finds each word only once.",
      },
    ],
    hyperframes: [
      {
        name: msg("Linked narration"),
        patchSummary: msg("Audition a new take and replace a caption and its audio together."),
        icon: AudioLinesIcon,
        instructions:
          "Add a Narration panel to Studio. Select a sentence to seek to its cue, listen to the original and audition a local audio file. Show the available time and label estimated word timings. Block takes that overlap the next cue, including after an outside edit. Apply the audio and caption together without overwriting other assets or moving neighboring clips. Test Undo and reopen on a sample project. Leave my actual project and the Studio server untouched.",
      },
    ],
    squoosh: [
      {
        name: msg("Batch compression"),
        patchSummary: msg("Compare sizes and download JPEGs from a batch of images."),
        icon: LayersIcon,
        instructions:
          "Let me drop several images into Squoosh to compress them one at a time. Show each thumbnail, original and JPEG sizes, a total, Download, Compare and Remove with Undo. Give duplicate names distinct filenames. Keep successful results available when an image fails, when I leave Compare or when I undo a removal. Leave original files untouched and keep the single-image editor.",
      },
    ],
    excalidraw: [
      {
        name: msg("Code window"),
        patchSummary: msg(
          "Add editable code blocks with syntax colors and optional window controls.",
        ),
        icon: BracesIcon,
        instructions:
          "Add a Code Window tool to the board. Let me paste real code, choose a language, show syntax colors, toggle the three traffic lights, resize the window and double-click to edit. Preserve indentation and the original string. Use stock-readable shapes and bound text. Verify undo, saving and reopening in both editions and vector SVG export with readable code.",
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
  }),
);

export function editorPatchIdea(appId: string) {
  for (const idea of ideas.get(appId) ?? []) {
    if ("patchSummary" in idea) return idea;
  }
  return null;
}

export function SourceModIdeas({
  appId,
  appName,
  onChoose,
  onLoadPatch,
}: {
  appId: string;
  appName: string;
  onLoadPatch?: (() => void) | undefined;
  onChoose: (idea: { name: string; instructions: string }) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const options = ideas.get(appId);
  if (!options) return null;
  const patch = editorPatchIdea(appId);
  return (
    <section className="space-y-1">
      {patch && onLoadPatch ? (
        <div className="mb-3 space-y-2 border-b pb-3">
          <h3 className="text-xs font-medium text-muted-foreground">
            {gt("Reviewed source patch")}
          </h3>
          <div className="flex items-center gap-2 font-medium">
            <patch.icon className="size-4" />
            {m(patch.name)}
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">{m(patch.patchSummary)}</p>
          <Button size="compact" variant="outline" className="w-full" onClick={onLoadPatch}>
            {gt("Load patch for review")}
          </Button>
        </div>
      ) : null}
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
