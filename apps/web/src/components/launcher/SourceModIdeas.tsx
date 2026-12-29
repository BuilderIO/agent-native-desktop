import { sourcePackages } from "@agent-native/shell/sourcePackages";
import { editorPatchIntents } from "@agent-native/shell/editorSources";
import { msg } from "gt-react";
import {
  ApertureIcon,
  AudioLinesIcon,
  BlendIcon,
  BookmarkIcon,
  BracesIcon,
  ContrastIcon,
  FlipHorizontal2Icon,
  CalendarArrowUpIcon,
  Columns2Icon,
  CopyIcon,
  CropIcon,
  DownloadIcon,
  EyeIcon,
  EyeOffIcon,
  FileSearchIcon,
  FocusIcon,
  Grid3X3Icon,
  HighlighterIcon,
  InboxIcon,
  LayersIcon,
  Link2Icon,
  ListChecksIcon,
  PinIcon,
  PlayIcon,
  MoonIcon,
  MessageCircleIcon,
  PaletteIcon,
  PanelsTopLeftIcon,
  PictureInPicture2Icon,
  PrinterIcon,
  RefreshCwIcon,
  RepeatIcon,
  Rows3Icon,
  RulerIcon,
  ScanLineIcon,
  ScanTextIcon,
  ScissorsIcon,
  SlidersHorizontalIcon,
  SigmaIcon,
  StarIcon,
  TableIcon,
  TimerIcon,
  TypeIcon,
  Unlink2Icon,
  UsersIcon,
  WorkflowIcon,
} from "lucide-react";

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
        name: msg("Pinned Swatches"),
        patchSha256: sourcePackages["figcraft-swatch-pinning"].patchId,
        patchSummary: msg(
          "Right-click a swatch to pin or unpin it. Pinned colors come first in every file.",
        ),
        icon: PaletteIcon,
        instructions: sourcePackages["figcraft-swatch-pinning"].manifest.metadata.intent,
      },
      {
        name: msg("Export sets"),
        patchSha256: sourcePackages["figcraft-export-presets"].patchId,
        patchSummary: msg("Add 1x, 2x and 3x PNG exports together, or choose SVG or WebP."),
        icon: DownloadIcon,
        instructions: sourcePackages["figcraft-export-presets"].manifest.metadata.intent,
      },
      {
        name: msg("PDF page order"),
        patchSha256: sourcePackages["figcraft-pdf-page-order"].patchId,
        patchSummary: msg(
          "Choose frames and set their order in one PDF without moving them on the canvas.",
        ),
        icon: Rows3Icon,
        instructions: sourcePackages["figcraft-pdf-page-order"].manifest.metadata.intent,
      },
      {
        name: msg("Merge shades"),
        patchSha256: sourcePackages["figcraft-merge-shades"].patchId,
        patchSummary: msg(
          "Turn six nearly identical grays into one consistent fill across the selection.",
        ),
        icon: BlendIcon,
        instructions: sourcePackages["figcraft-merge-shades"].manifest.metadata.intent,
      },
      {
        name: msg({ context: "FigCraft View menu command" })`Compare gaps`,
        patchSha256: sourcePackages["figcraft-compare-gaps"].patchId,
        patchSummary: msg("Spot the one uneven gap in a row of cards."),
        icon: RulerIcon,
        instructions: sourcePackages["figcraft-compare-gaps"].manifest.metadata.intent,
      },
      {
        name: msg({ context: "FigCraft Text menu command" })`Stress test text`,
        patchSha256: sourcePackages["figcraft-stress-test-text"].patchId,
        patchSummary: msg(
          "Stretch labels by 35% to see which buttons break when the design gets translated.",
        ),
        icon: TypeIcon,
        instructions: sourcePackages["figcraft-stress-test-text"].manifest.metadata.intent,
      },
      {
        name: msg("Simulate colorblindness"),
        patchSha256: sourcePackages["figcraft-simulate-colorblindness"].patchId,
        patchSummary: msg(
          "See which red and green chart lines become indistinguishable without changing a single fill.",
        ),
        icon: EyeIcon,
        instructions: sourcePackages["figcraft-simulate-colorblindness"].manifest.metadata.intent,
      },
      {
        name: msg({ context: "FigCraft Dev Mode Measurements command" })`Check tap zones`,
        patchSha256: sourcePackages["figcraft-check-tap-zones"].patchId,
        patchSummary: msg(
          "Highlight undersized prototype hotspots and overlapping hit areas in Dev Mode.",
        ),
        icon: ScanLineIcon,
        instructions: sourcePackages["figcraft-check-tap-zones"].manifest.metadata.intent,
      },
      {
        name: msg({ context: "FigCraft View menu command" })`Explode layers`,
        patchSha256: sourcePackages["figcraft-explode-layers"].patchId,
        patchSummary: msg(
          "Tilt the current frame in 3D on the canvas and spread its layers with soft shadows to inspect and select buried layers without changing the document. Shift+U does the same as Shift+3, for Mac keyboard layouts where Shift+3 already has another job (Hungarian, Bulgarian – Standard, Canadian – PC, Thai – Pattachote, Polish – QWERTZ and Dvorak – Left-Handed).",
        ),
        icon: LayersIcon,
        instructions: sourcePackages["figcraft-explode-layers"].manifest.metadata.intent,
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
        name: msg("Separate texture"),
        patchSha256: sourcePackages["photocraft-separate-texture"].patchId,
        patchSummary: msg(
          "Move the radius slider until skin texture separates from skin tone, then retouch either layer independently.",
        ),
        icon: LayersIcon,
        instructions: sourcePackages["photocraft-separate-texture"].manifest.metadata.intent,
      },
      {
        name: msg("Find and replace layer names"),
        patchSha256: sourcePackages["photocraft-layer-names"].patchId,
        patchSummary: msg(
          "Replace a phrase across selected layer names without changing the text on your canvas.",
        ),
        icon: FileSearchIcon,
        instructions: sourcePackages["photocraft-layer-names"].manifest.metadata.intent,
      },
      {
        name: msg({ context: "PhotoCraft Select and Mask View Mode command" })`Check fringes`,
        patchSha256: sourcePackages["photocraft-check-fringes"].patchId,
        patchSummary: msg(
          "Inspect translucent mask edges on dark and light matte previews to spot halo fringes.",
        ),
        icon: EyeIcon,
        instructions: sourcePackages["photocraft-check-fringes"].manifest.metadata.intent,
      },
      {
        name: msg("Darkroom Layout"),
        capture: "photocraft-darkroom" as const,
        patchSha256: "d99e8de53e5d3501c0e22d0535c591f5b45d1f33977a8bb1758048b35026bf7e",
        patchSummary: msg(
          "Edge-to-edge canvas under a compact dark header, floating frosted Layers and Color Adjustments cards, and a separate far-right tool rail.",
        ),
        icon: ApertureIcon,
        instructions:
          "Add a floating Darkroom workspace and open on it once: fill the canvas edge to edge beneath a compact single-row dark header, with no info or coordinate bar, floating rounded translucent Layers and Color Adjustments cards, and a separate narrow single-column tool rail at the far right, with restrained pink accents. Keep every real tool, adjustment layer, undo step, shortcut, and workspace switch working so Essentials is one click away.",
      },
      {
        name: msg("Masked adjustment"),
        icon: ContrastIcon,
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
        name: msg("Compare scanned text"),
        capture: "pdfcraft-ocr" as const,
        patchSummary: msg("Check what changed and replace only the words you choose."),
        icon: ScanTextIcon,
        instructions: editorPatchIntents.pdfcraft,
      },
      {
        name: msg("Agent mentions"),
        capture: "pdfcraft-agent-mentions" as const,
        patchSha256: sourcePackages["pdfcraft-agent-mentions"].patchId,
        patchSummary: msg(
          "Tag @Claude or @ChatGPT in any PDF comment to summarize clauses, flag risks, or draft redlines in place.",
        ),
        icon: MessageCircleIcon,
        instructions: sourcePackages["pdfcraft-agent-mentions"].manifest.metadata.intent,
      },
      {
        name: msg("Find blanks"),
        capture: "pdfcraft-find-blanks" as const,
        patchSha256: sourcePackages["pdfcraft-find-blanks"].patchId,
        patchSummary: msg(
          "Select likely blank backs in a duplex scan so you can review and delete them together.",
        ),
        icon: FileSearchIcon,
        instructions: sourcePackages["pdfcraft-find-blanks"].manifest.metadata.intent,
      },
      {
        name: msg("Find duplicate pages"),
        capture: "pdfcraft-find-duplicates" as const,
        patchSha256: sourcePackages["pdfcraft-find-duplicates"].patchId,
        patchSummary: msg("Select repeated pages for review and keep the first copy of each."),
        icon: LayersIcon,
        instructions: sourcePackages["pdfcraft-find-duplicates"].manifest.metadata.intent,
      },
      {
        name: msg("Interleave scans"),
        capture: "pdfcraft-interleave-scans" as const,
        patchSha256: sourcePackages["pdfcraft-interleave-scans"].patchId,
        patchSummary: msg(
          "Combine a stack of fronts and a reversed stack of backs into one correctly ordered PDF.",
        ),
        icon: LayersIcon,
        instructions: sourcePackages["pdfcraft-interleave-scans"].manifest.metadata.intent,
      },
      {
        name: msg("Split spreads"),
        capture: "pdfcraft-split-spreads" as const,
        patchSha256: sourcePackages["pdfcraft-split-spreads"].patchId,
        patchSummary: msg(
          "Turn a scan with two book pages per image into individually readable pages in order.",
        ),
        icon: Columns2Icon,
        instructions: sourcePackages["pdfcraft-split-spreads"].manifest.metadata.intent,
      },
    ],
    deckcraft: [
      {
        name: msg("Estimate pacing"),
        capture: "deckcraft-estimate-pacing" as const,
        patchSummary: msg(
          "Spot slides whose speaker notes take longer to read than the time you set.",
        ),
        icon: PlayIcon,
        instructions: editorPatchIntents.deckcraft,
      },
      {
        name: msg("Flag overflow"),
        capture: "deckcraft-flag-overflow" as const,
        patchSha256: sourcePackages["deckcraft-flag-overflow"].patchId,
        patchSummary: msg("Jump to text boxes that still spill past their edges after auto-fit."),
        icon: EyeIcon,
        instructions: sourcePackages["deckcraft-flag-overflow"].manifest.metadata.intent,
      },
    ],
    wordcraft: [
      {
        name: msg("Find repeats"),
        capture: "wordcraft-find-repeats" as const,
        patchSummary: msg("Jump between copies of the same paragraph in your document."),
        icon: CopyIcon,
        instructions: editorPatchIntents.wordcraft,
      },
      {
        name: msg("Check acronyms"),
        capture: "wordcraft-check-acronyms" as const,
        patchSha256: sourcePackages["wordcraft-check-acronyms"].patchId,
        patchSummary: msg("Find acronyms used before you spell them out."),
        icon: FileSearchIcon,
        instructions: sourcePackages["wordcraft-check-acronyms"].manifest.metadata.intent,
      },
    ],
    designcraft: [
      {
        name: msg("Size cover"),
        capture: "designcraft-size-cover" as const,
        patchSummary: msg(
          "Calculate the spine, folds and full cover size for a perfect-bound book.",
        ),
        icon: RulerIcon,
        instructions: editorPatchIntents.designcraft,
      },
      {
        name: msg("Weigh copies"),
        capture: "designcraft-weigh-copies" as const,
        patchSha256: sourcePackages["designcraft-weigh-copies"].patchId,
        patchSummary: msg("Estimate the paper weight of one copy or a whole print run."),
        icon: PrinterIcon,
        instructions: sourcePackages["designcraft-weigh-copies"].manifest.metadata.intent,
      },
    ],
    cadcraft: [
      {
        name: msg("Total paths"),
        capture: "cadcraft-total-paths" as const,
        patchSummary: msg(
          "Add up path lengths by layer and copy the totals for a cutting estimate.",
        ),
        icon: SigmaIcon,
        instructions: editorPatchIntents.cadcraft,
      },
      {
        name: msg("Group circles"),
        capture: "cadcraft-group-circles" as const,
        patchSha256: sourcePackages["cadcraft-group-circles"].patchId,
        patchSummary: msg("Compare circle diameters and copy center coordinates by layer."),
        icon: ApertureIcon,
        instructions: sourcePackages["cadcraft-group-circles"].manifest.metadata.intent,
      },
    ],
    filmcraft: [
      {
        name: msg("Copy chapters"),
        capture: "filmcraft-copy-chapters" as const,
        patchSummary: msg("Preview timeline markers as YouTube chapters and copy the timestamps."),
        icon: BookmarkIcon,
        instructions: editorPatchIntents.filmcraft,
      },
      {
        name: msg("Zoom clicks"),
        capture: "filmcraft-zoom-clicks" as const,
        patchSha256: sourcePackages["filmcraft-zoom-clicks"].patchId,
        patchSummary: msg("Turn recorded clicks into editable zoom keyframes on a video clip."),
        icon: ScanLineIcon,
        instructions: sourcePackages["filmcraft-zoom-clicks"].manifest.metadata.intent,
      },
    ],
    soundcraft: [
      {
        name: msg("Select alternates"),
        capture: "soundcraft-select-alternates" as const,
        patchSummary: msg("Select every other hit of each MIDI pitch to adjust its velocity."),
        icon: AudioLinesIcon,
        instructions: editorPatchIntents.soundcraft,
      },
      {
        name: msg("Strum chords"),
        capture: "soundcraft-strum-chords" as const,
        patchSha256: sourcePackages["soundcraft-strum-chords"].patchId,
        patchSummary: msg("Stagger MIDI chord notes from low to high or high to low in one edit."),
        icon: LayersIcon,
        instructions: sourcePackages["soundcraft-strum-chords"].manifest.metadata.intent,
      },
    ],
    materialcraft: [
      {
        name: msg("Find dead ends"),
        capture: "materialcraft-find-dead-ends" as const,
        patchSummary: msg("Jump to branches that never reach a material output."),
        icon: ScanLineIcon,
        instructions: editorPatchIntents.materialcraft,
      },
      {
        name: msg("Trace impact"),
        capture: "materialcraft-trace-impact" as const,
        patchSha256: sourcePackages["materialcraft-trace-impact"].patchId,
        patchSummary: msg("See the shortest path from a selected node to each output it affects."),
        icon: BlendIcon,
        instructions: sourcePackages["materialcraft-trace-impact"].manifest.metadata.intent,
      },
    ],
    effectcraft: [
      {
        name: msg("Find gaps"),
        capture: "effectcraft-find-gaps" as const,
        patchSummary: msg("Jump to frames in the work area with no enabled visual layer."),
        icon: Columns2Icon,
        instructions: editorPatchIntents.effectcraft,
      },
      {
        name: msg("Find busy frames"),
        capture: "effectcraft-find-busy-frames" as const,
        patchSha256: sourcePackages["effectcraft-find-busy-frames"].patchId,
        patchSummary: msg("Jump to the busiest spans and see which visible layers overlap."),
        icon: LayersIcon,
        instructions: sourcePackages["effectcraft-find-busy-frames"].manifest.metadata.intent,
      },
    ],
    gridcraft: [
      {
        name: msg("Unpivot columns"),
        capture: "gridcraft-unpivot-columns" as const,
        patchSummary: msg("Turn columns into rows on a new sheet. Keep the original intact."),
        icon: TableIcon,
        instructions: editorPatchIntents.gridcraft,
      },
      {
        name: msg("Compare sheets"),
        capture: "gridcraft-compare-sheets" as const,
        patchSha256: sourcePackages["gridcraft-compare-sheets"].patchId,
        patchSummary: msg(
          "Compare two sheets cell by cell and highlight changed, added, and removed values right on the grid.",
        ),
        icon: Columns2Icon,
        instructions: sourcePackages["gridcraft-compare-sheets"].manifest.metadata.intent,
      },
    ],
    notecraft: [
      {
        name: msg("Show backlinks"),
        capture: "notecraft-show-backlinks" as const,
        patchSummary: msg(
          "Open referring paragraphs from other pages in your notebooks that link to the current page.",
        ),
        icon: Link2Icon,
        instructions: editorPatchIntents.notecraft,
      },
      {
        name: msg("Find broken links"),
        capture: "notecraft-find-broken-links" as const,
        patchSha256: sourcePackages["notecraft-find-broken-links"].patchId,
        patchSummary: msg(
          "Scan your notebooks from search and list unresolved local link targets without creating new pages.",
        ),
        icon: Unlink2Icon,
        instructions: sourcePackages["notecraft-find-broken-links"].manifest.metadata.intent,
      },
    ],
    mailcraft: [
      {
        name: msg("Split inbox"),
        capture: "mailcraft-split-inbox" as const,
        patchSummary: msg(
          "Separate mailing lists and automated notices from direct conversations inside your Inbox.",
        ),
        icon: InboxIcon,
        instructions: editorPatchIntents.mailcraft,
      },
      {
        name: msg("Check audience"),
        capture: "mailcraft-check-audience" as const,
        patchSha256: sourcePackages["mailcraft-check-audience"].patchId,
        patchSummary: msg(
          "Highlight recipients added since the previous reply alongside external and lookalike checks on Reply All.",
        ),
        icon: UsersIcon,
        instructions: sourcePackages["mailcraft-check-audience"].manifest.metadata.intent,
      },
    ],
    vectorcraft: [
      {
        name: msg("Compare gaps"),
        capture: "vectorcraft-compare-gaps" as const,
        patchSummary: msg(
          "Mark the one uneven gap in a row of selected shapes right on the canvas.",
        ),
        icon: RulerIcon,
        instructions: editorPatchIntents.vectorcraft,
      },
      {
        name: msg("Flag fractional edges"),
        capture: "vectorcraft-flag-fractional-edges" as const,
        patchSha256: sourcePackages["vectorcraft-flag-fractional-edges"].patchId,
        patchSummary: msg(
          "List shapes whose edges land between whole pixels at your export scale before you export.",
        ),
        icon: Grid3X3Icon,
        instructions: sourcePackages["vectorcraft-flag-fractional-edges"].manifest.metadata.intent,
      },
    ],
    lightcraft: [
      {
        name: msg("Focus peaking"),
        capture: "lightcraft-focus-peaking" as const,
        patchSummary: msg("Highlight sharp edges to check focus."),
        icon: FocusIcon,
        instructions: editorPatchIntents.lightcraft,
      },
      {
        name: msg("Blink compare"),
        capture: "lightcraft-blink-compare" as const,
        patchSha256: sourcePackages["lightcraft-blink-compare"].patchId,
        patchSummary: msg(
          "Flip between two shots at the exact same pan and zoom so small focus and exposure shifts stand out.",
        ),
        icon: EyeIcon,
        instructions: sourcePackages["lightcraft-blink-compare"].manifest.metadata.intent,
      },
      {
        name: msg("Darkroom theme"),
        capture: "lightcraft-darkroom" as const,
        patchSha256: sourcePackages["lightcraft-darkroom"].patchId,
        patchSummary: msg(
          "A charcoal theme with rounded floating panels, a slim tool rail and pink accents. Switch back to Charcoal at any time.",
        ),
        icon: ApertureIcon,
        instructions: sourcePackages["lightcraft-darkroom"].manifest.metadata.intent,
      },
    ],
    solidcraft: [
      {
        name: msg("Check bed fit"),
        capture: "solidcraft-check-bed-fit" as const,
        patchSummary: msg(
          "Test a solid in all six axis orientations against your printer volume and edge clearance.",
        ),
        icon: PrinterIcon,
        instructions: editorPatchIntents.solidcraft,
      },
      {
        name: msg("Compare blanks"),
        capture: "solidcraft-compare-blanks" as const,
        patchSha256: sourcePackages["solidcraft-compare-blanks"].patchId,
        patchSummary: msg(
          "Compare rectangular billet and round bar stock, allowance, volume removed, and yield per solid.",
        ),
        icon: RulerIcon,
        instructions: sourcePackages["solidcraft-compare-blanks"].manifest.metadata.intent,
      },
    ],
    texturecraft: [
      {
        name: msg("Check seams"),
        capture: "texturecraft-check-seams" as const,
        patchSummary: msg(
          "Compare opposite edges of a composed channel against nearby gradients and mark the worst wrap seams.",
        ),
        icon: Grid3X3Icon,
        instructions: editorPatchIntents.texturecraft,
      },
      {
        name: msg("Budget maps"),
        capture: "texturecraft-budget-maps" as const,
        patchSha256: sourcePackages["texturecraft-budget-maps"].patchId,
        patchSummary: msg(
          "Estimate delivery memory by set and channel with mip levels, comparing full and half resolution formats.",
        ),
        icon: LayersIcon,
        instructions: sourcePackages["texturecraft-budget-maps"].manifest.metadata.intent,
      },
    ],
    hyperframes: [
      {
        name: msg("Replace narration"),
        capture: "hyperframes-narration" as const,
        patchSummary: msg("Listen to a new take and update the audio and caption together."),
        icon: AudioLinesIcon,
        instructions: editorPatchIntents.hyperframes,
      },
      {
        name: msg("Copy chapters"),
        capture: "hyperframes-copy-chapters" as const,
        patchSha256: sourcePackages["hyperframes-copy-chapters"].patchId,
        patchSummary: msg(
          "Paste a finished list of chapter titles and timestamps straight into a video description.",
        ),
        icon: CopyIcon,
        instructions: sourcePackages["hyperframes-copy-chapters"].manifest.metadata.intent,
      },
    ],
    posthog: [
      {
        name: msg("Pin baseline"),
        capture: "posthog-pin-baseline" as const,
        patchSummary: msg(
          "Pin the numbers on a dashboard and see how much each one changes after a refresh.",
        ),
        icon: PinIcon,
        instructions: editorPatchIntents.posthog,
      },
      {
        name: msg("Rotate dashboards"),
        patchSha256: sourcePackages["posthog-rotate-dashboards"].patchId,
        patchSummary: msg(
          "Cycle through product, revenue and reliability dashboards on one fullscreen team display.",
        ),
        icon: RepeatIcon,
        instructions: sourcePackages["posthog-rotate-dashboards"].manifest.metadata.intent,
      },
    ],
    opendaw: [
      {
        name: msg("Strip silence"),
        patchSummary: msg(
          "Cut the dead air between vocal takes while keeping every phrase on the beat.",
        ),
        icon: ScissorsIcon,
        instructions: editorPatchIntents.opendaw,
      },
      {
        name: msg("Select alternates"),
        patchSha256: sourcePackages["opendaw-select-alternates"].patchId,
        patchSummary: msg(
          "Select every second hi-hat in one move and soften the offbeats together.",
        ),
        icon: AudioLinesIcon,
        instructions: sourcePackages["opendaw-select-alternates"].manifest.metadata.intent,
      },
    ],
    affine: [
      {
        name: msg("Export everything"),
        patchSummary: msg("Save every doc as Markdown in one zip, with folders and attachments."),
        icon: FileSearchIcon,
        instructions: editorPatchIntents.affine,
      },
      {
        name: msg("Remind me"),
        patchSummary: msg("Get a reminder about any line or to-do."),
        icon: FileSearchIcon,
        instructions: sourcePackages["affine-reminders"].manifest.metadata.intent,
        patchSha256: sourcePackages["affine-reminders"].patchId,
      },
    ],
    "actual-budget": [
      {
        name: msg("Check balances"),
        patchSummary: msg(
          "Compare YNAB account balances with transaction totals before importing a file.",
        ),
        icon: FileSearchIcon,
        instructions: editorPatchIntents["actual-budget"],
      },
      {
        name: msg("Find possible duplicates"),
        patchSummary: msg("Review transactions with the same account, payee, date and amount."),
        icon: FileSearchIcon,
        instructions: sourcePackages["actual-budget-find-repeats"].manifest.metadata.intent,
        patchSha256: sourcePackages["actual-budget-find-repeats"].patchId,
      },
    ],
    pireel: [
      {
        name: msg("Import captions"),
        patchSummary: msg("Bring an SRT file onto the timeline as editable captions."),
        icon: TypeIcon,
        instructions: editorPatchIntents.pireel,
      },
      {
        name: msg("Find and replace"),
        patchSha256: sourcePackages["pireel-correct-all"].patchId,
        patchSummary: msg(
          "Correct a name or phrase across captions without changing their timing.",
        ),
        icon: FileSearchIcon,
        instructions: sourcePackages["pireel-correct-all"].manifest.metadata.intent,
      },
    ],
    openpencil: [
      {
        name: msg("Agent mentions"),
        patchSummary: msg(
          "Tag @Claude or @ChatGPT on a design pin. Read the reply there and choose which changes to apply.",
        ),
        icon: MessageCircleIcon,
        instructions: editorPatchIntents.openpencil,
      },
      {
        name: msg("Compare gaps"),
        patchSha256: sourcePackages["openpencil-spacing-guides"].patchId,
        patchSummary: msg("Spot the one uneven gap in a row of cards."),
        icon: RulerIcon,
        instructions: sourcePackages["openpencil-spacing-guides"].manifest.metadata.intent,
      },
      {
        name: msg("Remap fonts"),
        capture: "openpencil-remap-fonts" as const,
        patchSha256: sourcePackages["openpencil-remap-fonts"].patchId,
        patchSummary: msg(
          "Switch a page to a new typeface and map missing Semibold to Medium in one pass.",
        ),
        icon: TypeIcon,
        instructions: sourcePackages["openpencil-remap-fonts"].manifest.metadata.intent,
      },
      {
        name: msg("Stress test text"),
        patchSha256: sourcePackages["openpencil-stress-test-text"].patchId,
        patchSummary: msg(
          "Stretch labels by 35% to see which buttons break when the design gets translated.",
        ),
        icon: TypeIcon,
        instructions: sourcePackages["openpencil-stress-test-text"].manifest.metadata.intent,
      },
      {
        name: msg("Preview breakpoints"),
        patchSha256: sourcePackages["openpencil-preview-breakpoints"].patchId,
        patchSummary: msg(
          "See the same checkout at phone, tablet and desktop widths before a button wraps offscreen.",
        ),
        icon: PanelsTopLeftIcon,
        instructions: sourcePackages["openpencil-preview-breakpoints"].manifest.metadata.intent,
      },
      {
        name: msg("Simulate colorblindness"),
        patchSha256: sourcePackages["openpencil-simulate-colorblindness"].patchId,
        patchSummary: msg(
          "See which red and green chart lines become indistinguishable without changing a single fill.",
        ),
        icon: ApertureIcon,
        instructions: sourcePackages["openpencil-simulate-colorblindness"].manifest.metadata.intent,
      },
      {
        name: msg("Export sets"),
        patchSha256: sourcePackages["openpencil-export-sets"].patchId,
        patchSummary: msg(
          "Add 1x, 2x and 3x PNGs plus SVG in one click. Export them together as a ZIP.",
        ),
        icon: DownloadIcon,
        instructions: sourcePackages["openpencil-export-sets"].manifest.metadata.intent,
      },
      {
        name: msg("Merge shades"),
        patchSha256: sourcePackages["openpencil-merge-shades"].patchId,
        patchSummary: msg(
          "Turn six nearly identical grays into one consistent fill across the selection.",
        ),
        icon: PaletteIcon,
        instructions: sourcePackages["openpencil-merge-shades"].manifest.metadata.intent,
      },
      {
        name: msg("Copy all text"),
        patchSha256: sourcePackages["openpencil-copy-all-text"].patchId,
        patchSummary: msg(
          "Copy text from a frame or several layers in reading order, ready to paste anywhere.",
        ),
        icon: CopyIcon,
        instructions: sourcePackages["openpencil-copy-all-text"].manifest.metadata.intent,
      },
    ],
    opendesign: [
      {
        name: msg("Design feedback"),
        patchSummary: msg(
          "Tag @Claude in a comment to get feedback on your work without leaving the design.",
        ),
        icon: MessageCircleIcon,
        instructions: editorPatchIntents.opendesign,
      },
      {
        name: msg("Check tap targets"),
        patchSha256: sourcePackages["opendesign-check-tap-targets"].patchId,
        patchSummary: msg("Find small buttons and links at the current preview size."),
        icon: ScanLineIcon,
        instructions: sourcePackages["opendesign-check-tap-targets"].manifest.metadata.intent,
      },
    ],
    openslide: [
      {
        name: msg("Agent mentions"),
        patchSummary: msg(
          "Tag @Claude or @ChatGPT in a slide comment for suggestions about the selected text or region.",
        ),
        icon: MessageCircleIcon,
        instructions: editorPatchIntents.openslide,
      },
      {
        name: msg("Skip slides"),
        patchSha256: sourcePackages["openslide-skip-slides"].patchId,
        patchSummary: msg(
          "Give the short version of a talk without deleting the technical slides from your deck.",
        ),
        icon: EyeOffIcon,
        instructions: sourcePackages["openslide-skip-slides"].manifest.metadata.intent,
      },
      {
        name: msg("Rehearse slide timing"),
        patchSha256: sourcePackages["openslide-speaker-notes"].patchId,
        patchSummary: msg("See which slides run long before you present."),
        icon: TimerIcon,
        instructions: sourcePackages["openslide-speaker-notes"].manifest.metadata.intent,
      },
      {
        name: msg("Print handouts"),
        patchSha256: sourcePackages["openslide-print-handouts"].patchId,
        patchSummary: msg("Put three slides beside ruled note space on each PDF page."),
        icon: PrinterIcon,
        instructions: sourcePackages["openslide-print-handouts"].manifest.metadata.intent,
      },
      {
        name: msg("Loop slides"),
        patchSha256: sourcePackages["openslide-loop-slides"].patchId,
        patchSummary: msg(
          "Let a product demo repeat on a booth screen while the opening slides play only once.",
        ),
        icon: RepeatIcon,
        instructions: sourcePackages["openslide-loop-slides"].manifest.metadata.intent,
      },
      {
        name: msg("Speaker teleprompter"),
        patchSha256: sourcePackages["openslide-speaker-teleprompter"].patchId,
        patchSummary: msg(
          "Read scrolling speaker notes while keeping the next slide and elapsed time in view.",
        ),
        icon: ScanTextIcon,
        instructions: sourcePackages["openslide-speaker-teleprompter"].manifest.metadata.intent,
      },
    ],
    presenton: [
      {
        name: msg("Deck feedback"),
        patchSummary: msg(
          "Ask @Claude to tighten a slide or clarify its main point in a comment thread.",
        ),
        icon: MessageCircleIcon,
        instructions: editorPatchIntents.presenton,
      },
      {
        name: msg("Flag overflow"),
        patchSha256: sourcePackages["presenton-flag-overflow"].patchId,
        patchSummary: msg("Jump to slides with clipped text."),
        icon: ScanTextIcon,
        instructions: sourcePackages["presenton-flag-overflow"].manifest.metadata.intent,
      },
    ],
    univer: [
      {
        name: msg("Ask about selection"),
        patchSummary: msg(
          "Ask your agent about the cells you selected. You see exactly what is shared before it is sent.",
        ),
        icon: ScanTextIcon,
        instructions: editorPatchIntents.univer,
      },
      {
        name: msg("Agent mentions"),
        capture: "univer-agent-mentions" as const,
        patchSha256: sourcePackages["univer-agent-mentions"].patchId,
        patchSummary: msg(
          "Tag @Claude or @ChatGPT in any cell comment to debug formulas, clean columns, or explain numbers in place.",
        ),
        icon: MessageCircleIcon,
        instructions: sourcePackages["univer-agent-mentions"].manifest.metadata.intent,
      },
      {
        name: msg("Audit formulas"),
        capture: "univer-formula-auditor" as const,
        patchSha256: sourcePackages["univer-formula-auditor"].patchId,
        patchSummary: msg(
          "Trace a formula step by step and highlight the cells it uses and affects.",
        ),
        icon: HighlighterIcon,
        instructions: sourcePackages["univer-formula-auditor"].manifest.metadata.intent,
      },
      {
        name: msg("Unpivot columns"),
        capture: "univer-unpivot-columns" as const,
        patchSha256: sourcePackages["univer-unpivot-columns"].patchId,
        patchSummary: msg(
          "Turn twelve monthly columns into a clean list of dates and sales with each customer still attached.",
        ),
        icon: TableIcon,
        instructions: sourcePackages["univer-unpivot-columns"].manifest.metadata.intent,
      },
      {
        name: msg("Match names"),
        capture: "univer-match-names" as const,
        patchSha256: sourcePackages["univer-match-names"].patchId,
        patchSummary: msg(
          "Pair 'Acme, Inc.' with 'ACME Incorporated' across two lists and leave ambiguous matches for review.",
        ),
        icon: WorkflowIcon,
        instructions: sourcePackages["univer-match-names"].manifest.metadata.intent,
      },
      {
        name: msg("Compare sheets"),
        capture: "univer-compare-sheets" as const,
        patchSha256: sourcePackages["univer-compare-sheets"].patchId,
        patchSummary: msg("See exactly which prices changed between two versions of a quote."),
        icon: Columns2Icon,
        instructions: sourcePackages["univer-compare-sheets"].manifest.metadata.intent,
      },
      {
        name: msg("Split rows"),
        capture: "univer-split-rows" as const,
        patchSha256: sourcePackages["univer-split-rows"].patchId,
        patchSummary: msg(
          "Turn a comma-separated guest list into one row per person with the event details copied down.",
        ),
        icon: Rows3Icon,
        instructions: sourcePackages["univer-split-rows"].manifest.metadata.intent,
      },
      {
        name: msg("Quick pivot"),
        capture: "univer-quick-pivot" as const,
        patchSha256: sourcePackages["univer-quick-pivot"].patchId,
        patchSummary: msg("Turn a sales sheet into totals by region and month in one click."),
        icon: TableIcon,
        instructions: sourcePackages["univer-quick-pivot"].manifest.metadata.intent,
      },
      {
        name: msg("Keep latest"),
        capture: "univer-keep-latest" as const,
        patchSha256: sourcePackages["univer-keep-latest"].patchId,
        patchSummary: msg("Keep the newest row for each ID and save older rows for reference."),
        icon: TableIcon,
        instructions: sourcePackages["univer-keep-latest"].manifest.metadata.intent,
      },
      {
        name: msg("Highlight duplicates"),
        capture: "univer-highlight-duplicates" as const,
        patchSha256: sourcePackages["univer-highlight-duplicates"].patchId,
        patchSummary: msg("Spot repeated values or rows and copy clean data to a new sheet."),
        icon: HighlighterIcon,
        instructions: sourcePackages["univer-highlight-duplicates"].manifest.metadata.intent,
      },
    ],
    opencode: [
      {
        name: msg("Review progress"),
        patchSummary: msg("Mark each changed file reviewed and jump to the next one."),
        icon: ListChecksIcon,
        instructions: editorPatchIntents.opencode,
      },
      {
        name: msg("Diff bookmarks"),
        patchSha256: sourcePackages["opencode-diff-bookmarks"].patchId,
        patchSummary: msg(
          "Pin diff hunks to revisit and track reviewed files across your workspace.",
        ),
        icon: BookmarkIcon,
        instructions: sourcePackages["opencode-diff-bookmarks"].manifest.metadata.intent,
      },
    ],
    squoosh: [
      {
        name: msg("Compress multiple images"),
        capture: "squoosh-batch" as const,
        patchSummary: msg("Compare a set of photos and save the finished JPEGs together."),
        icon: LayersIcon,
        instructions: editorPatchIntents.squoosh,
      },
      {
        name: msg("Compression recipes"),
        capture: "squoosh-presets" as const,
        patchSha256: sourcePackages["squoosh-presets"].patchId,
        patchSummary: msg(
          "Pick a recipe for web images, avatars or social posts, then fine-tune the quality.",
        ),
        icon: SlidersHorizontalIcon,
        instructions: sourcePackages["squoosh-presets"].manifest.metadata.intent,
      },
      {
        name: msg("Crop freely"),
        patchSha256: sourcePackages["squoosh-crop-freely"].patchId,
        patchSummary: sourcePackages["squoosh-crop-freely"].manifest.description,
        icon: CropIcon,
        instructions: sourcePackages["squoosh-crop-freely"].manifest.metadata.intent,
      },
      {
        name: msg("Choose background"),
        patchSha256: sourcePackages["squoosh-choose-background"].patchId,
        patchSummary: msg(
          "Put a transparent logo on the exact brand color before exporting a JPEG.",
        ),
        icon: PaletteIcon,
        instructions: sourcePackages["squoosh-choose-background"].manifest.metadata.intent,
      },
      {
        name: msg("Limit size"),
        patchSha256: sourcePackages["squoosh-limit-size"].patchId,
        patchSummary: msg(
          "Fit a JPEG under a size limit, such as 50 KB, without guessing at the quality slider.",
        ),
        icon: RulerIcon,
        instructions: sourcePackages["squoosh-limit-size"].manifest.metadata.intent,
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
        patchSha256: sourcePackages["excalidraw-dark"].patchId,
        patchSummary: msg(
          "Follow Desktop’s theme with a true black canvas, keep images true to color, and show matching hex values in the color picker.",
        ),
        icon: MoonIcon,
        instructions: sourcePackages["excalidraw-dark"].manifest.metadata.intent,
      },
      {
        name: msg("Present frames"),
        patchSha256: sourcePackages["excalidraw-slides"].patchId,
        patchSummary: msg(
          "Use the arrow keys to move between frames and Esc to return to your canvas.",
        ),
        icon: PlayIcon,
        instructions: sourcePackages["excalidraw-slides"].manifest.metadata.intent,
      },
      {
        name: msg("Paste table"),
        patchSha256: sourcePackages["excalidraw-paste-table"].patchId,
        patchSummary: msg(
          "Turn copied spreadsheet cells into an editable whiteboard table in one paste.",
        ),
        icon: TableIcon,
        instructions: sourcePackages["excalidraw-paste-table"].manifest.metadata.intent,
      },
      {
        name: msg("Insert equation"),
        patchSha256: sourcePackages["excalidraw-insert-equation"].patchId,
        patchSummary: msg(
          "Type a LaTeX fraction and get a sharp equation you can reopen and edit on the board.",
        ),
        icon: SigmaIcon,
        instructions: sourcePackages["excalidraw-insert-equation"].manifest.metadata.intent,
      },
      {
        name: msg("Export grid"),
        patchSha256: sourcePackages["excalidraw-export-grid"].patchId,
        patchSummary: msg("Keep the graph paper behind a floor plan when saving it as a PNG."),
        icon: Grid3X3Icon,
        instructions: sourcePackages["excalidraw-export-grid"].manifest.metadata.intent,
      },
      {
        name: msg("Highlight words"),
        patchSha256: sourcePackages["excalidraw-highlight-words"].patchId,
        patchSummary: msg(
          "Mark just the deadline in yellow without breaking a paragraph into separate boxes.",
        ),
        icon: HighlighterIcon,
        instructions: sourcePackages["excalidraw-highlight-words"].manifest.metadata.intent,
      },
      {
        name: msg("Select branch"),
        patchSha256: sourcePackages["excalidraw-select-branch"].patchId,
        patchSummary: msg(
          "Move an entire decision branch in one drag without disturbing the rest of the flowchart.",
        ),
        icon: WorkflowIcon,
        instructions: sourcePackages["excalidraw-select-branch"].manifest.metadata.intent,
      },
      {
        name: msg("Tidy diagram"),
        patchSha256: sourcePackages["excalidraw-tidy-diagram"].patchId,
        patchSummary: msg(
          "Turn a tangled flowchart into readable rows while keeping its arrows attached.",
        ),
        icon: Rows3Icon,
        instructions: sourcePackages["excalidraw-tidy-diagram"].manifest.metadata.intent,
      },
      {
        name: sourcePackages["excalidraw-run-diagram"].manifest.title,
        patchSha256: sourcePackages["excalidraw-run-diagram"].patchId,
        patchSummary: sourcePackages["excalidraw-run-diagram"].manifest.description,
        icon: PlayIcon,
        instructions: sourcePackages["excalidraw-run-diagram"].manifest.metadata.intent,
      },
      {
        name: msg("Agent mentions"),
        patchSha256: sourcePackages["excalidraw-agent-mentions"].patchId,
        patchSummary: msg(
          "Drop a comment pin on any diagram and tag @Claude or @ChatGPT to redraw flows or add missing steps.",
        ),
        icon: MessageCircleIcon,
        instructions: sourcePackages["excalidraw-agent-mentions"].manifest.metadata.intent,
      },
      {
        name: msg("Editable tables"),
        icon: TableIcon,
        instructions:
          "Add editable tables with bound text and a row insert control. Wrap long cell text and reflow neighbors together. Test a 3 by 3 table, undo a row insertion and verify that stock Excalidraw can still read every cell after export.",
      },
    ],
    "super-productivity": [
      {
        name: msg("Today three"),
        capture: "super-productivity-focus3" as const,
        patchSummary: msg(
          "Pin up to three tasks in Today and fold the rest away without hiding urgent work.",
        ),
        icon: StarIcon,
        instructions: editorPatchIntents["super-productivity"],
      },
      {
        name: msg("Reschedule overdue tasks"),
        capture: "super-productivity-freshstart" as const,
        patchSha256: sourcePackages["super-productivity-freshstart"].patchId,
        patchSummary: msg("Move missed plans together without changing deadlines."),
        icon: CalendarArrowUpIcon,
        instructions: sourcePackages["super-productivity-freshstart"].manifest.metadata.intent,
      },
      {
        name: msg("Quick capture"),
        capture: "super-productivity-quick-capture" as const,
        patchSha256: sourcePackages["super-productivity-quick-capture"].patchId,
        patchSummary: msg(
          "Type a task, date, #project and duration in one line. Press Enter to save.",
        ),
        icon: InboxIcon,
        instructions: sourcePackages["super-productivity-quick-capture"].manifest.metadata.intent,
      },
    ],
    jspaint: [
      {
        name: msg("Mirror brush"),
        capture: "jspaint-mirror-brush" as const,
        patchSummary: msg(
          "Paint symmetrical shapes in one stroke with horizontal or vertical brush mirroring.",
        ),
        icon: FlipHorizontal2Icon,
        instructions: editorPatchIntents.jspaint,
      },
      {
        name: msg("Tile preview"),
        capture: "jspaint-tile-preview" as const,
        patchSha256: sourcePackages["jspaint-tile-preview"].patchId,
        patchSummary: msg(
          "Preview seamless patterns in a live 3x3 grid while painting the center tile.",
        ),
        icon: Grid3X3Icon,
        instructions: sourcePackages["jspaint-tile-preview"].manifest.metadata.intent,
      },
    ],
  }),
);

// A digest names exactly one reviewed patch. An unknown digest has no card, so it can never
// borrow another mod's title, summary or intent. Only a call with no digest gets the base mod.
export function editorPatchIdea(appId: string, sha256?: string) {
  const entries = ideas.get(appId) ?? [];
  if (sha256) {
    for (const idea of entries) {
      if ("patchSha256" in idea && idea.patchSha256 === sha256) return idea;
    }
    return null;
  }
  for (const idea of entries) {
    if ("patchSummary" in idea && !("patchSha256" in idea)) return idea;
  }
  return null;
}
