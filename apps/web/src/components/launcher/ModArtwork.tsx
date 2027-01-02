import videos from "../../../../../agent-native/upstream/packages/mods/desktop/store/store-mod-videos.json";
import type { StoreClip } from "./StoreVideo";
import { staticEditorListings } from "./developerToolsCatalog";
import compareResults from "../../../../../agent-native/upstream/mods/dbeaver/dbeaver-compare-results/mod.json";
import { packageForPatch, desktopSourcePackages } from "@agent-native/shell/sourcePackages";
import keyboard from "../../../../../agent-native/upstream/mods/mailspring/keyboard-triage/mod.json";
import smartFollowups from "../../../../../agent-native/upstream/mods/mailspring/mailspring-smart-followups/mod.json";
import copyMermaid from "../../../../../agent-native/upstream/mods/dbeaver/dbeaver-copy-mermaid/mod.json";
import splitInbox from "../../../../../agent-native/upstream/mods/mailspring/mailspring-split-inbox/mod.json";
import checkRecipients from "../../../../../agent-native/upstream/mods/mailspring/mailspring-check-recipients/mod.json";
import appFlowyMentions from "../../../../../agent-native/upstream/mods/appflowy/appflowy-agent-mentions/mod.json";
import appFlowyMarkdown from "../../../../../agent-native/upstream/mods/appflowy/appflowy-export-markdown/mod.json";
import dbeaver from "../../../../../agent-native/upstream/mods/dbeaver/dbeaver-assistant/mod.json";
import zedCursorMode from "../../../../../agent-native/upstream/mods/zed/zed-cursor-mode/mod.json" with { type: "json" };
import zedCompareSyntax from "../../../../../agent-native/upstream/mods/zed/zed-compare-syntax/mod.json" with { type: "json" };
import zedOpenWorkspace from "../../../../../agent-native/upstream/mods/zed/zed-open-workspace/mod.json" with { type: "json" };
import rscodePrMap from "../../../../../agent-native/upstream/mods/rscode/rscode-pr-map/mod.json" with { type: "json" };
import rscodePeelStack from "../../../../../agent-native/upstream/mods/rscode/rscode-peel-stack/mod.json" with { type: "json" };
import musescoreFindParallels from "../../../../../agent-native/upstream/mods/musescore/musescore-find-parallels/mod.json" with { type: "json" };
import musescoreCheckPageTurns from "../../../../../agent-native/upstream/mods/musescore/musescore-check-page-turns/mod.json" with { type: "json" };
import audacityDetectPlosives from "../../../../../agent-native/upstream/mods/audacity/audacity-detect-plosives/mod.json" with { type: "json" };
import audacityTameSibilance from "../../../../../agent-native/upstream/mods/audacity/audacity-tame-sibilance/mod.json" with { type: "json" };
import dbgateConfirmWrites from "../../../../../agent-native/upstream/mods/dbgate/dbgate-confirm-writes/mod.json" with { type: "json" };
import dbgateExplainPlan from "../../../../../agent-native/upstream/mods/dbgate/dbgate-explain-plan/mod.json" with { type: "json" };
import { descriptionFor, summaryFor, univerCompareSheetsDescription } from "./storeDescriptions";
import { immichModListings } from "./developerToolsCatalog";
import { msg } from "gt-react";
import { m, type MessageResolver } from "~/i18n/messages";
import { galleryImages } from "./StoreGallery";
import { univerEditorSpec, univerFormulaHelperSha256 } from "@agent-native/shell/editorSources";
import { sha256 } from "@noble/hashes/sha2";

const artwork = import.meta.glob<string>("./mod-promo/*.{svg,webp}", {
  eager: true,
  query: "?url",
  import: "default",
});

const packageMedia = import.meta.glob<string>(
  "../../../../../agent-native/upstream/mods/*/*/assets/*.{svg,webp,png,jpg,jpeg,mp4}",
  {
    eager: true,
    query: "?url",
    import: "default",
  },
);
const packaged = new Map<
  string,
  {
    app: string;
    id: string;
    icon: string;
    summary: string;
    description: string;
    screenshots: string[];
    video?: string;
    metadata: object;
  }
>(desktopSourcePackages.map(({ manifest }) => [manifest.id, manifest]));
packaged.set("mailspring-palette", keyboard);
packaged.set(smartFollowups.id, smartFollowups);
packaged.set(splitInbox.id, splitInbox);
packaged.set(checkRecipients.id, checkRecipients);
packaged.set(dbeaver.id, dbeaver);
packaged.set(copyMermaid.id, copyMermaid);
packaged.set(compareResults.id, compareResults);
packaged.set(appFlowyMentions.id, appFlowyMentions);
packaged.set(appFlowyMarkdown.id, appFlowyMarkdown);
packaged.set(zedCursorMode.id, zedCursorMode);
packaged.set(zedCompareSyntax.id, zedCompareSyntax);
packaged.set(zedOpenWorkspace.id, zedOpenWorkspace);
packaged.set(rscodePrMap.id, rscodePrMap);
packaged.set(rscodePeelStack.id, rscodePeelStack);
packaged.set(musescoreFindParallels.id, musescoreFindParallels);
packaged.set(musescoreCheckPageTurns.id, musescoreCheckPageTurns);
packaged.set(audacityDetectPlosives.id, audacityDetectPlosives);
packaged.set(audacityTameSibilance.id, audacityTameSibilance);
packaged.set(dbgateConfirmWrites.id, dbgateConfirmWrites);
packaged.set(dbgateExplainPlan.id, dbgateExplainPlan);

function asset(manifest: { app: string; id: string }, path: string) {
  return packageMedia[
    "../../../../../agent-native/upstream/mods/" + manifest.app + "/" + manifest.id + "/" + path
  ];
}

const summaries = new Map([
  ...staticEditorListings.map((m) => [m.promoId, m.summary] as const),
  [
    "excalidraw-slides",
    msg("Use the arrow keys to move between frames and Esc to return to your canvas."),
  ],
  ["excalidraw-code", msg("Draw code with syntax highlighting.")],
  [
    "excalidraw-paste-table",
    msg("Turn copied spreadsheet cells into an editable whiteboard table in one paste."),
  ],
  [
    "excalidraw-insert-equation",
    msg("Type a LaTeX fraction and get a sharp equation you can reopen and edit on the board."),
  ],
  ["excalidraw-agent-mentions", msg("Tag @Claude or @ChatGPT on a diagram.")],
  [
    "excalidraw-export-grid",
    msg("Keep the graph paper behind a floor plan when saving it as a PNG."),
  ],
  [
    "excalidraw-highlight-words",
    msg("Mark just the deadline in yellow without breaking a paragraph into separate boxes."),
  ],
  [
    "excalidraw-select-branch",
    msg("Move an entire decision branch in one drag without disturbing the rest of the flowchart."),
  ],
  [
    "excalidraw-tidy-diagram",
    msg("Turn a tangled flowchart into readable rows while keeping its arrows attached."),
  ],
  ["simple-sidebar", msg("Keep chats in order as agents finish.")],
  ["browser-element-picker", msg("Attach page elements to chat.")],
  ["agent-inbox", msg("Find chats that need a response.")],
  ["figcraft-classic", msg("Dock the tools in a top bar, like classic Figma.")],
  [
    "figcraft-swatch-pinning",
    msg("Pin favorite color swatches in the color picker and reuse them across files."),
  ],
  ["figcraft-export-presets", msg("Three PNG sizes in one step")],
  [
    "figcraft-pdf-page-order",
    msg("Choose frames and set their order in one PDF without moving them on the canvas."),
  ],
  [
    "figcraft-merge-shades",
    msg("Turn six nearly identical grays into one consistent fill across the selection."),
  ],
  ["figcraft-compare-gaps", msg("Spot the one uneven gap in a row of cards.")],
  [
    "figcraft-stress-test-text",
    msg("Stretch labels by 35% to see which buttons break when the design gets translated."),
  ],
  ["figcraft-simulate-colorblindness", msg("Compare four color vision modes.")],
  ["figcraft-check-tap-zones", msg("Audit tap target sizes and hit-area overlaps in Dev Mode.")],
  ["figcraft-explode-layers", msg("Pull the current frame's layers apart in 3D on the canvas.")],
  ["photocraft-history", msg("Slide across your canvas to compare edits.")],
  ["photocraft-separate-texture", msg("Retouch skin texture and tone separately.")],
  ["photocraft-layer-names", msg("Rename selected layers while keeping the rest of each name.")],
  ["photocraft-check-fringes", msg("Spot white and dark matte halo fringes in Select and Mask.")],
  ["photocraft-darkroom", msg("Edit edge to edge in PhotoCraft.")],
  ["pdfcraft-agent-mentions", msg("Get a second opinion on a clause in the same comment thread.")],
  ["pdfcraft-ocr", msg("Check what changed and replace only the words you choose.")],
  [
    "pdfcraft-find-blanks",
    msg("Select likely blank backs in a duplex scan so you can review and delete them together."),
  ],
  ["pdfcraft-find-duplicates", msg("Spot repeats in a merged PDF.")],
  [
    "pdfcraft-interleave-scans",
    msg("Combine a stack of fronts and a reversed stack of backs into one correctly ordered PDF."),
  ],
  [
    "pdfcraft-split-spreads",
    msg("Turn a scan with two book pages per image into individually readable pages in order."),
  ],
  [
    "jspaint-mirror-brush",
    msg("Paint symmetrical shapes in one stroke with horizontal or vertical brush mirroring."),
  ],
  [
    "jspaint-tile-preview",
    msg("Preview seamless patterns in a live 3x3 grid while painting the center tile."),
  ],
  [
    "posthog-pin-baseline",
    msg("Pin the numbers on a dashboard and see how much each one changes after a refresh."),
  ],
  [
    "deckcraft-estimate-pacing",
    msg("Spot slides whose speaker notes take longer to read than the time you set."),
  ],
  [
    "deckcraft-flag-overflow",
    msg("Jump to text boxes that still spill past their edges after auto-fit."),
  ],
  ["wordcraft-find-repeats", msg("Jump between copies of the same paragraph in your document.")],
  ["wordcraft-check-acronyms", msg("Find acronyms used before you spell them out.")],
  ["materialcraft-find-dead-ends", msg("Jump to branches that never reach a material output.")],
  [
    "materialcraft-trace-impact",
    msg("See the shortest path from a selected node to each output it affects."),
  ],
  ["effectcraft-find-gaps", msg("Jump to frames in the work area with no enabled visual layer.")],
  [
    "effectcraft-find-busy-frames",
    msg("Jump to the busiest spans and see which visible layers overlap."),
  ],
  [
    "designcraft-size-cover",
    msg("Calculate the spine, folds and full cover size for a perfect-bound book."),
  ],
  ["designcraft-weigh-copies", msg("Estimate the paper weight of one copy or a whole print run.")],
  [
    "cadcraft-total-paths",
    msg("Add up path lengths by layer and copy the totals for a cutting estimate."),
  ],
  ["cadcraft-group-circles", msg("Compare circle diameters and copy center coordinates by layer.")],
  [
    "filmcraft-copy-chapters",
    msg("Preview timeline markers as YouTube chapters and copy the timestamps."),
  ],
  [
    "filmcraft-zoom-clicks",
    msg("Turn recorded clicks into editable zoom keyframes on a video clip."),
  ],
  [
    "soundcraft-select-alternates",
    msg("Select every other hit of each MIDI pitch to adjust its velocity."),
  ],
  [
    "soundcraft-strum-chords",
    msg("Stagger MIDI chord notes from low to high or high to low in one edit."),
  ],
  [
    "gridcraft-unpivot-columns",
    msg("Turn columns into rows on a new sheet. Keep the original intact."),
  ],
  [
    "gridcraft-compare-sheets",
    msg(
      "Compare two sheets cell by cell and highlight changed, added, and removed values right on the grid.",
    ),
  ],
  ["hyperframes-zoom-clicks", msg("Zoom in on clicked controls using a recording’s click log.")],
  [
    "notecraft-show-backlinks",
    msg(
      "Open referring paragraphs from other pages in your notebooks that link to the current page.",
    ),
  ],
  [
    "notecraft-find-broken-links",
    msg(
      "Scan your notebooks from search and list unresolved local link targets without creating new pages.",
    ),
  ],
  [
    "mailcraft-split-inbox",
    msg(
      "Separate mailing lists and automated notices from direct conversations inside your Inbox.",
    ),
  ],
  [
    "mailcraft-check-audience",
    msg(
      "Highlight recipients added since the previous reply alongside external and lookalike checks on Reply All.",
    ),
  ],
  [
    "vectorcraft-compare-gaps",
    msg("Mark the one uneven gap in a row of selected shapes right on the canvas."),
  ],
  [
    "vectorcraft-flag-fractional-edges",
    msg(
      "List shapes whose edges land between whole pixels at your export scale before you export.",
    ),
  ],
  ["lightcraft-focus-peaking", msg("Highlight sharp edges to check focus.")],
  [
    "lightcraft-blink-compare",
    msg(
      "Flip between two shots at the exact same pan and zoom so small focus and exposure shifts stand out.",
    ),
  ],
  [
    "lightcraft-darkroom",
    msg(
      "A charcoal theme with rounded floating panels, a slim tool rail and pink accents. Switch back to Charcoal at any time.",
    ),
  ],
  [
    "solidcraft-check-bed-fit",
    msg(
      "Test a solid in all six axis orientations against your printer volume and edge clearance.",
    ),
  ],
  [
    "solidcraft-compare-blanks",
    msg(
      "Compare rectangular billet and round bar stock, allowance, volume removed, and yield per solid.",
    ),
  ],
  [
    "texturecraft-check-seams",
    msg(
      "Compare opposite edges of a composed channel against nearby gradients and mark the worst wrap seams.",
    ),
  ],
  [
    "texturecraft-budget-maps",
    msg(
      "Estimate delivery memory by set and channel with mip levels, comparing full and half resolution formats.",
    ),
  ],
  [
    "hyperframes-copy-chapters",
    msg(
      "Paste a finished list of chapter titles and timestamps straight into a video description.",
    ),
  ],
  ["hyperframes-narration", msg("Replace a caption and its audio together.")],
  [
    "opendaw-select-alternates",
    msg("Select every second hi-hat in one move and soften the offbeats together."),
  ],
  [
    "opendaw-strip-silence",
    msg("Cut the dead air between vocal takes while keeping every phrase on the beat."),
  ],
  [
    "opendesign-check-tap-targets",
    msg("Find small buttons and links at the current preview size."),
  ],
  ["presenton-flag-overflow", msg("Jump to slides with clipped text.")],
  [
    "actual-budget-check-balances",
    msg("Compare YNAB account balances with transaction totals before importing a file."),
  ],
  [
    "actual-budget-find-repeats",
    msg("Review transactions with the same account, payee, date and amount."),
  ],
  [
    "affine-export-markdown",
    msg("Save every doc as Markdown in one zip, with folders and attachments."),
  ],
  ["affine-reminders", msg("Get a reminder about any line or to-do.")],
  ["pireel-import-captions", msg("Bring an SRT file onto the timeline as editable captions.")],
  [
    "pireel-correct-all",
    msg("Correct a name or phrase across captions without changing their timing."),
  ],
  ["squoosh-batch", msg("Compare a set of photos and save the finished JPEGs together.")],
  [
    "squoosh-choose-background",
    msg("Put a transparent logo on the exact brand color before exporting a JPEG."),
  ],
  [
    "squoosh-limit-size",
    msg("Fit a JPEG under a size limit, such as 50 KB, without guessing at the quality slider."),
  ],
  [
    "squoosh-presets",
    msg("Pick a recipe for web images, avatars or social posts, then fine-tune the quality."),
  ],
  [
    "super-productivity-focus3",
    msg("Pin up to three tasks in Today and fold the rest away without hiding urgent work."),
  ],
  ["super-productivity-freshstart", msg("Move missed plans together without changing deadlines.")],
  [
    "super-productivity-quick-capture",
    msg("Type a task, date, #project and duration in one line. Press Enter to save."),
  ],
  [
    "posthog-rotate-dashboards",
    msg(
      "Cycle through product, revenue and reliability dashboards on one fullscreen team display.",
    ),
  ],
  ["opencode-review", msg("Mark a file reviewed and jump to the next diff.")],
  [
    "opencode-diff-bookmarks",
    msg("Pin diff hunks to revisit and track reviewed files across your workspace."),
  ],
  ["calendar-focus-blocks", msg("Block focus time")],
  ["calendar-meeting-briefs", msg("Prepare a private brief from an event.")],
  ["calendar-conflict-preview", msg("Check overlaps and try a different time.")],
  ["meetings-to-tasks", msg("Review action items as proposed tasks.")],
  ["mail-priority-inbox", msg("Show important conversations first.")],
  ["mail-split-pane", msg("Read mail beside your inbox.")],
  ["mail-compose-dock", msg("Write a draft while browsing your inbox.")],
  ["clips-copy-chapters", msg("Preview and copy edited chapters as YouTube timestamps.")],
  ["clips-loop-selection", msg("Replay a selected transcript passage until you press Escape.")],
  ["design-stress-text", msg("Expand labels by 35% without changing the design.")],
  ["design-check-tap-zones", msg("Highlight small or overlapping touch targets.")],
  ["mail-unanswered-questions", msg("Spot questions your draft hasn’t answered.")],
  ["content-promise-checklist", msg("Turn promises in your note into a checklist.")],
  ["local-assistant-mentions", msg("Mention an assistant in a Docs comment.")],
  ["original-tabs", msg("Open each file in its own launcher tab.")],
  ["independent-theme", msg("Match the launcher’s light or dark theme.")],
  ["agent-mentions", msg("Tag an agent in a canvas comment.")],
  ["photocraft-agent-mentions", msg("Ask an agent about a selected layer.")],
  ["merge-review-draft-tray", msg("Find unsent review comments by file.")],
  [appFlowyMentions.id, msg("Get answers beside your notes.")],
  [appFlowyMarkdown.id, msg("Keep headings, checklists, tables and code.")],
  ["appflowy-assistant", msg("Ask about selected text on a page.")],
  ["dbeaver-assistant", msg("Ask about selected SQL without running it.")],
  ["mailspring-palette", msg("Type an action and apply it to the selected message.")],
  [
    "mailspring-split-inbox",
    msg(
      "Switch from a crowded inbox to conversations with people while newsletters wait in their own view.",
    ),
  ],
  [
    "mailspring-check-recipients",
    msg("Catch a reply headed to the whole group and switch to the sender before sending."),
  ],
  [
    "mailspring-smart-followups",
    msg("Flag sent threads still awaiting a reply with one-click snooze or follow-up draft."),
  ],
  [
    "mailspring-agents",
    msg("Ask about selected threads only. The assistant can’t search, send, move or delete mail."),
  ],
  [
    "zed-cursor-mode",
    msg("Style Zed in matte Cursor Dark Midnight and Light with VS Code and Cursor keybindings."),
  ],
  [
    "zed-compare-syntax",
    msg("See the one expression that changed inside a file full of formatting edits."),
  ],
  [
    "zed-open-workspace",
    msg(
      "Open a VS Code workspace file and watch every local project folder appear together in Zed.",
    ),
  ],
  [
    "rscode-pr-map",
    msg(
      "See every changed file as a treemap tile grouped by folder and zoom straight into its diff.",
    ),
  ],
  [
    "rscode-peel-stack",
    msg("Read a stack of commits or branches as one diff, then peel out any layer by itself."),
  ],
  [
    "zed-agent-tasks",
    msg("Save selected code with its file name and line number from Zed’s task runner."),
  ],
  [
    "zed-quiet-defaults",
    msg("Hide the minimap, disable telemetry and enable autosave, format on save and Git tabs."),
  ],
  ["zen-arc-command-chrome", msg("Float the address bar over a full-bleed page, Arc style.")],
  ["zed-minimal-focus", msg("Hide tabs, breadcrumbs, scrollbars and gutter icons.")],
  [compareResults.id, msg("Find added, removed and changed cells across two open SQL results.")],
  [copyMermaid.id, msg("Paste an editable database relationship diagram straight into a README.")],
  ["dbeaver-query-studio", msg("Scan results with right-aligned numbers.")],
  ["lapce-modal-editing", msg("Edit with Vim keybindings and a visible mode indicator.")],
  [
    "codeedit-focused-defaults",
    msg("Hide the minimap, dim inactive splits and show an 80-column guide."),
  ],
  ["compositor-navigator", msg("Show a map of the whole canvas when you zoom in past 300%.")],
  [
    "rustyfiles-adaptive-layout",
    msg("Open photo and video folders as tiles and keep lists elsewhere."),
  ],
  [
    "ghostty-fix-this-error",
    msg("Select an error and press ⇧⌘I to ask Agent Native how to fix it."),
  ],
  [
    "ghostty-natural-language-terminal",
    msg("Press ⌘I to describe what you want and ask Agent Native for a shell command."),
  ],
  [
    "ghostty-toggle-tabs",
    msg("Jump straight between logs and a shell even when six other tabs sit between them."),
  ],
  [
    "ghostty-assistant-handoff",
    msg("Capture terminal scrollback or screen output for an assistant with Cmd+Shift+A."),
  ],
  [
    "ghostty-macos-comfort",
    msg("Use Option as Alt, copy-on-select, balanced padding and the Ctrl+` quick terminal."),
  ],
  ["presenton-comments", msg("Ask @Claude to refine a slide.")],
  ["opendesign-comments", msg("Mention @Claude in an OpenDesign comment.")],
  [
    "univer-agent-mentions",
    msg("Ask Claude or ChatGPT about a cell and get a reply in the same thread."),
  ],
  ["univer-compare-sheets", univerCompareSheetsDescription],
  [
    "univer-split-rows",
    msg(
      "Turn a comma-separated guest list into one row per person with the event details copied down.",
    ),
  ],
  ["univer-quick-pivot", msg("Turn a sales sheet into totals by region and month in one click.")],
  ["univer-keep-latest", msg("Keep the newest row for each ID and save older rows for reference.")],
  [
    "univer-highlight-duplicates",
    msg("Spot repeated values or rows and copy clean data to a new sheet."),
  ],
  [
    "univer-formula-auditor",
    msg("Trace a formula step by step and highlight the cells it uses and affects."),
  ],
  [
    "univer-unpivot-columns",
    msg(
      "Turn twelve monthly columns into a clean list of dates and sales with each customer still attached.",
    ),
  ],
  [
    "univer-match-names",
    msg(
      "Pair 'Acme, Inc.' with 'ACME Incorporated' across two lists and leave ambiguous matches for review.",
    ),
  ],
  [
    "openslide-agent-mentions",
    msg(
      "Tag @Claude or @ChatGPT in a slide comment for suggestions about the selected text or region.",
    ),
  ],
  [
    "openslide-skip-slides",
    msg("Give the short version of a talk without deleting the technical slides from your deck."),
  ],
  ["openslide-speaker-notes", msg("See which slides run long before you present.")],
  ["openslide-print-handouts", msg("Put three slides beside ruled note space on each PDF page.")],
  [
    "openslide-loop-slides",
    msg("Let a product demo repeat on a booth screen while the opening slides play only once."),
  ],
  [
    "openslide-speaker-teleprompter",
    msg("Read scrolling speaker notes while keeping the next slide and elapsed time in view."),
  ],
  ["openpencil-agent-mentions", msg("Apply layout and copy fixes from design comments.")],
  ["openpencil-spacing-guides", msg("Spot the one uneven gap in a row of cards.")],
  [
    "openpencil-remap-fonts",
    msg("Switch a page to a new typeface and map missing Semibold to Medium in one pass."),
  ],
  [
    "openpencil-stress-test-text",
    msg("Stretch labels by 35% to see which buttons break when the design gets translated."),
  ],
  [
    "openpencil-preview-breakpoints",
    msg(
      "See the same checkout at phone, tablet and desktop widths before a button wraps offscreen.",
    ),
  ],
  [
    "openpencil-simulate-colorblindness",
    msg(
      "See which red and green chart lines become indistinguishable without changing a single fill.",
    ),
  ],
  [
    "openpencil-export-sets",
    msg("Add 1x, 2x and 3x PNGs plus SVG in one click. Export them together as a ZIP."),
  ],
  [
    "openpencil-merge-shades",
    msg("Turn six nearly identical grays into one consistent fill across the selection."),
  ],
  [
    "openpencil-copy-all-text",
    msg("Copy text from a frame or several layers in reading order, ready to paste anywhere."),
  ],
  ["zen-agent-split-view", msg("Tile Zen beside your full Agent Native chat window.")],
  ["zen-ask-my-tabs", msg("Choose pages and edit exactly what goes to your assistant.")],
  ["zen-website-redesign", msg("Save a type size and contrast setting for one site.")],
  ["zen-tab-cleanup", msg("Close duplicate and idle tabs in one pass and restore them later.")],
  [
    "zen-snooze-tabs",
    msg("Send a research tab away until tomorrow morning and have it reopen in its workspace."),
  ],
  ...immichModListings.map((mod) => [mod.promoId, mod.summary] as const),
  ["zen-link-scrolling", msg("Scroll two versions of a document together in split view.")],
  ["memos-carry-unfinished", msg("Copy unchecked tasks into a new memo linked to the original.")],
  ["memos-split-headings", msg("Review and create a linked memo for each Markdown heading.")],
  [
    "comfyui-compare-workflows",
    msg("Open Workflow to compare seeds, steps, samplers and links with another JSON file."),
  ],
  ["comfyui-trace-inputs", msg("Right-click a node to select all the nodes that feed into it.")],
  [
    "open-webui-compare-answers",
    msg("See which words or lines changed between two replies to the same prompt."),
  ],
  [
    "open-webui-collect-code",
    msg("Download every code block in a reply as one Markdown file, in order."),
  ],
  [
    "plannotator-check-overlaps",
    msg("Jump between edits that touch the same words before you send feedback."),
  ],
  [
    "plannotator-check-anchors",
    msg("Jump from a link that goes nowhere to its place in the Markdown."),
  ],
  ["openclaw-prompt-preflight", msg("Spot a risky action in your prompt before it runs.")],
  [
    "openclaw-session-brief-export",
    msg("Take a clean summary of this session into another workspace."),
  ],
  ["zen-smart-history", msg("Search a site within a date range from your keyboard.")],
  ["brave-ask-my-tabs", msg("Check the sources and wording before sharing a question.")],
  [
    "chrome-devtools-responsive-bar",
    msg("Find elements that push a local page past the edge of the viewport."),
  ],
  [
    "chrome-devtools-quick-ports",
    msg(
      "Fill common localhost ports (Vite, Next.js, Astro, Storybook) in one click without scanning.",
    ),
  ],
  [
    "storybook-story-jump",
    msg("Jump straight to any story from your local Storybook index directly from the top bar."),
  ],
  ["storybook-viewport-bar", msg("Check whether a story spills past the selected width.")],
  [
    "musescore-find-parallels",
    msg("Step through parallel 5ths and octaves between two parts using native selection."),
  ],
  [
    "musescore-check-page-turns",
    msg("Jump to part page breaks with too little rest to turn the page."),
  ],
  [
    "audacity-detect-plosives",
    msg("Label the pops and thumps in a voice recording so you can fix each one."),
  ],
  ["audacity-tame-sibilance", msg("Soften harsh S and SH sounds in a voice recording.")],
  [
    "svgedit-select-matching-paint",
    msg(
      "Select unlocked visible shapes with the same solid fill or stroke without touching gradients or inherited styles.",
    ),
  ],
  [
    "svgedit-merge-shades",
    msg("Preview similar fills on the canvas, then merge them in one undoable step."),
  ],
  [
    "graphviz-trace-branch",
    msg(
      "Right-click any rendered node to dim unreachable nodes without rewriting your DOT source. Press Escape to clear.",
    ),
  ],
  [
    "graphviz-shortest-route",
    msg(
      "Right-click a start node and pick a destination to highlight the fewest directed edges between them. Press Escape to clear.",
    ),
  ],
  [
    "dbgate-confirm-writes",
    msg("Ask before DROP, TRUNCATE, or an UPDATE or DELETE without WHERE runs from a query."),
  ],
  [
    "dbgate-explain-plan",
    msg(
      "Read the plan for a single SELECT on PostgreSQL, MySQL, MariaDB or SQLite without running it.",
    ),
  ],
  [
    "jsoncrack-create-patch",
    msg("Open Tools to generate and export an RFC 6902 JSON Patch edit list against pasted JSON."),
  ],
  [
    "jsoncrack-find-outliers",
    msg(
      "Right-click an array to jump to objects with missing keys or inconsistent value types. Press Escape to clear.",
    ),
  ],
]);

// Scope captures of app-specific tools to the app shown in the frame.
const nativeKeys = new Map([
  ["dbgate:confirm-writes", "dbgate-confirm-writes"],
  ["dbgate:explain-plan", "dbgate-explain-plan"],
  ["dbgate:dbgate-confirm-writes", "dbgate-confirm-writes"],
  ["dbgate:dbgate-explain-plan", "dbgate-explain-plan"],
  ...staticEditorListings.map((m) => [m.appId + ":" + m.id, m.promoId] as const),
  ...immichModListings.map((mod) => ["immich:" + mod.id, mod.promoId] as const),
  ["univer", "univer-ask-selection"],
  ["univer:" + univerEditorSpec.reviewedPatchSha256, "univer-ask-selection"],
  ["univer:" + univerFormulaHelperSha256, "univer-formula-helper"],
  ["opencode", "opencode-review"],
  ["presenton", "presenton-comments"],
  ["opendesign", "opendesign-comments"],
  ["openslide", "openslide-agent-mentions"],
  ["actual-budget", "actual-budget-check-balances"],
  ["affine", "affine-export-markdown"],
  ["pireel", "pireel-import-captions"],
  ["openpencil", "openpencil-agent-mentions"],
  ["opendaw", "opendaw-strip-silence"],
  ["appflowy:agent-mentions", appFlowyMentions.id],
  ["appflowy:export-markdown", appFlowyMarkdown.id],
  ["dbeaver:compare-results", compareResults.id],
  ["dbeaver:copy-mermaid", copyMermaid.id],
  ["dbeaver:assistant", "dbeaver-assistant"],
  ["mailspring:keyboard-palette", "mailspring-palette"],
  ["mailspring:mailspring-smart-followups", "mailspring-smart-followups"],
  ["mailspring:split-inbox", "mailspring-split-inbox"],
  ["mailspring:check-recipients", "mailspring-check-recipients"],
  ["mailspring:local-agents", "mailspring-agents"],
  ["zed:cursor-mode", "zed-cursor-mode"],
  ["zed:compare-syntax", "zed-compare-syntax"],
  ["zed:open-workspace", "zed-open-workspace"],
  ["zed:quiet-defaults", "zed-quiet-defaults"],
  ["rscode:pr-map", "rscode-pr-map"],
  ["rscode:peel-stack", "rscode-peel-stack"],
  ["ghostty:assistant-handoff", "ghostty-assistant-handoff"],
  ["ghostty:macos-comfort", "ghostty-macos-comfort"],
  ["opendesign:comments", "opendesign-comments"],
  ["presenton:comments", "presenton-comments"],
  ["openpencil:comments", "openpencil-agent-mentions"],
  ["musescore:find-parallels", "musescore-find-parallels"],
  ["musescore:check-page-turns", "musescore-check-page-turns"],
  ["audacity:detect-plosives", "audacity-detect-plosives"],
  ["audacity:tame-sibilance", "audacity-tame-sibilance"],
]);

function keyFor(id: string) {
  const native = nativeKeys.get(id);
  if (native) return native;
  if (packaged.has(id) || summaries.has(id) || Object.hasOwn(artwork, "./mod-promo/" + id + ".svg"))
    return id;
  const [app, tool, extra] = id.split(":");
  if (!app || extra !== undefined) return undefined;
  const promo = app + "-" + tool;
  if (tool && Object.hasOwn(artwork, "./mod-promo/" + promo + ".svg")) return promo;
  const packagedMod = tool && packageForPatch(app, tool);
  if (packagedMod) return packagedMod.id;
  if (tool === "agent-mentions" && (app === "figcraft" || app === "photocraft")) return tool;
  if (tool === "independent-theme") return tool;
  if (app === "figcraft" && tool === "original-tabs") return tool;
  return undefined;
}

export function modDescription(id: string) {
  const key = keyFor(id) ?? id;
  return descriptionFor(key) ?? packaged.get(key)?.description;
}

export function modSummary(id: string, resolve: MessageResolver = m) {
  const key = keyFor(id) ?? "";
  const summary = summaries.get(key);
  return summary ? resolve(summary) : (summaryFor(key) ?? packaged.get(key)?.summary);
}

// Only these specific frames in the app gallery show the feature enabled.
// Other entries can include a stock control, an illustration or an unrelated app view.
const galleryFrames = new Map<string, readonly [string, ...number[]]>([
  ["helio-custom-scale", ["helio", 0, 1]],
  ["dbeaver-query-studio", ["dbeaver-query-studio", 0, 1]],
  ["photocraft-darkroom", ["photocraft-darkroom", 0, 1]],
  ["mail-priority-inbox", ["mail-priority-inbox", 1]],
  ["mail-split-pane", ["mail-2", 2]],
  ["mail-compose-dock", ["mail-compose-dock", 1]],
  ["mail-unanswered-questions", ["mail-unanswered-questions", 1]],
  ["calendar-conflict-preview", ["calendar-conflict-preview", 1]],
  ["merge-review-draft-tray", ["merge-review-draft-tray", 1]],
  ["local-assistant-mentions", ["local-assistant-mentions", 0]],
]);

const clips: Record<string, StoreClip & { id: string }> = videos;
const videoSizes = new Map(Object.values(clips).map((clip) => [clip.id, clip]));

export function modVideo(id: string): StoreClip | undefined {
  const manifest = packaged.get(keyFor(id) ?? id);
  if (!manifest?.video) return;
  const src = asset(manifest, manifest.video);
  const size = videoSizes.get(manifest.id);
  return src && size ? { src, width: size.width, height: size.height } : undefined;
}

export function modImages(id: string): readonly string[] {
  const key = keyFor(id);
  if (!key) return [];
  if (id === "figcraft:agent-mentions") return galleryImages("figcraft-mentions") ?? [];
  if (id === "photocraft:agent-mentions") return galleryImages("photocraft-mentions") ?? [];
  const manifest = packaged.get(key);
  if (
    manifest &&
    !("illustration" in manifest.metadata) &&
    !("screenshotNote" in manifest.metadata)
  ) {
    return manifest.screenshots
      .map((path) => asset(manifest, path))
      .filter((url): url is string => !!url);
  }
  const [gallery, ...indices] = galleryFrames.get(key) ?? [];
  const frames = gallery ? galleryImages(gallery) : undefined;
  const base =
    "./mod-promo/" +
    (id === "t3:independent-theme" ? "t3-independent-theme" : key.replace(":", "-"));
  const shots = [1, 2].map(
    (index) =>
      artwork[base + "-preview-" + index + ".webp"] ?? artwork[base + "-" + index + ".webp"],
  );
  const images = [...indices.map((index) => frames?.[index]), ...shots].filter(
    (src): src is string => !!src,
  );
  // Lead with the feature in use, before the empty composer or setup view.
  switch (key) {
    case "mail-compose-dock":
    case "mail-priority-inbox":
    case "mail-split-pane":
      return images.reverse();
    default:
      return images;
  }
}

// Imports and personal mods can arrive without artwork. Derive a repeatable
// geometric tile locally, using only numbers from the digest in the SVG.
function generatedModIcon(id: string) {
  const bytes = sha256(new TextEncoder().encode(id));
  const hue = Math.round((bytes[0]! * 360) / 256);
  const tiles = Array.from({ length: 9 }, (_, i) => {
    const bits = bytes[i + 1]!;
    const x = 18 + (i % 3) * 14;
    const y = 18 + Math.floor(i / 3) * 14;
    const fill = bits & 4 ? "white" : `hsl(${hue + 45} 92% 76%)`;
    const shape = bits & 8 ? "M-6 -6H6A12 12 0 0 1-6 6Z" : "M-6 6V0a6 6 0 0 1 12 0v6Z";
    return `<path transform="translate(${x} ${y}) rotate(${90 * (bits & 3)})" fill="${fill}" d="${shape}"/>`;
  });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x2=".5" y2="1"><stop stop-color="hsl(${hue} 78% 51%)"/><stop offset="1" stop-color="hsl(${hue + 34} 73% 29%)"/></linearGradient></defs><rect width="64" height="64" rx="15" fill="url(#g)"/>${tiles.join("")}</svg>`;
  return "data:image/svg+xml," + encodeURIComponent(svg);
}

export function catalogModIcon(id: string) {
  const key = keyFor(id);
  const manifest = key && packaged.get(key);
  const icon = manifest
    ? asset(manifest, manifest.icon)
    : key && artwork["./mod-promo/" + key.replace(":", "-") + ".svg"];
  return icon || undefined;
}

export function modIcon(id: string) {
  return catalogModIcon(id) ?? generatedModIcon(id);
}

export function ModArtwork({
  id,
  small = false,
}: {
  readonly id: string;
  readonly small?: boolean | "mini";
}) {
  return (
    <img
      alt=""
      width={64}
      height={64}
      className={
        small === "mini"
          ? "size-5 shrink-0 rounded-md"
          : small
            ? "size-11 shrink-0 rounded-xl"
            : "size-16 shrink-0 rounded-2xl"
      }
      src={modIcon(id)}
    />
  );
}

// A publisher's emoji alone can be identical across listings. Keep it as a
// badge on the mod's own tile. Render publisher text only through React.
export function SharedModArtwork({ id, glyph }: { id: string; glyph?: string | undefined }) {
  const tile = <ModArtwork id={id} small />;
  if (typeof glyph !== "string" || !glyph.trim() || /^🖌️?$/.test(glyph.trim())) return tile;
  return (
    <span className="relative shrink-0" aria-hidden="true">
      {tile}
      <span className="absolute -right-1 -bottom-1 grid size-6 place-items-center overflow-hidden rounded-full bg-background text-base leading-none shadow-sm">
        {glyph}
      </span>
    </span>
  );
}
