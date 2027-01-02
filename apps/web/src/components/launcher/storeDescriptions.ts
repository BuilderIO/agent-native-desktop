import { staticEditorListings } from "./developerToolsCatalog";
import { sourcePackages } from "@agent-native/shell/sourcePackages";
import { T3_APP_NAME } from "@agent-native/shell/appNames";
import { m } from "~/i18n/messages";
import { msg, type Msg } from "gt-react";

export const univerCompareSheetsDescription = msg(
  "See exactly which values changed between two versions of a sheet.",
);

const descriptions: Readonly<Record<string, string | Msg>> = {
  ...Object.fromEntries(staticEditorListings.map((m) => [m.promoId, m.summary])),
  "forms-2": msg(
    "Forms is a form builder and an alternative to Google Forms and Typeform for creating surveys, signups and intake requests. Arrange your questions, share a link in seconds and review every response together in one organized workspace.",
  ),
  "analytics-2": msg(
    "Explore how people use your product. Compare activity over time and look for changes after a release.",
  ),
  "meeting-notes-2": msg(
    "Keep notes from each meeting together. Revisit decisions and check which follow-up tasks you agreed to take on.",
  ),
  "voice-2": msg(
    "Speak instead of typing. Dictate a message or a longer note, then check the transcript before using it.",
  ),
  "decks-2": msg(
    "Turn an outline into a slide presentation. Arrange the slides, refine the text and walk through the deck in order.",
  ),
  "brain-2": msg(
    "Keep project knowledge together. Find a note when you need the context behind a decision and revisit related ideas.",
  ),
  "browser-element-picker": msg`Open the browser beside a ${{ appName: T3_APP_NAME }} chat and select an element on the page. Its name appears in the composer so you can describe the change you want before sending.`,
  foyer: msg(
    "Open Home to answer a waiting question, review a failed run or pick up a recent thread. Choose Fleet to arrange chats on a canvas, or Activity to follow file changes. Customize Foyer lets you choose the wallpaper and which cards appear.",
  ),
  "foyer-fleet": msg(
    "Open Fleet beside the sidebar search box. Drag cards to group related chats, switch to Live to see active threads, or click a title to open the chat.",
  ),
  "foyer-activity": msg(
    "Click the pulse icon in a chat. Choose Touched and select a file to see its history, or turn on Follow in Files to track the agent across folders.",
  ),
  "j3-code": msg(
    "Scan compact chats, check usage in the side panel and switch between images by name. Open the slash menu to see skills first.",
  ),
  "workspace-panel": msg(
    "Open thread details to see your branch, scripts and context use together. Expand provider limits or machine load for more detail.",
  ),
  "image-switcher": msg(
    "Open a group of images and choose a filename below the preview to jump straight to that image. The arrow keys still work.",
  ),
  captains: msg(
    "Organize chats into crews with pixel art captains. Pin a captain to the sidebar and expand a crew to see its threads.",
  ),
  "thread-compaction": msg(
    "Right-click a thread and choose Compaction. Loop starts each run with a fresh session and a short note you can edit.",
  ),
  "simple-sidebar": msg(
    "Keep pinned chats in place as new messages arrive. Scan the sidebar for replies and open the conversation you want to continue.",
  ),
  "agent-inbox": msg(
    "See questions and approvals waiting for you across projects. Open a request to respond in its original chat.",
  ),
  "content-promise-checklist": msg(
    "Review the promises in your open note and jump to each one in context. Append the ones you choose as a checklist you can undo.",
  ),
  "original-tabs": msg(
    "Switch between open designs using the tabs at the top of the launcher. Each file gets its own tab.",
  ),
  "independent-theme": msg(
    "The editor follows the launcher when you switch between light and dark mode. Turn this off to choose the editor’s appearance separately.",
  ),
  "pdfcraft-agent-mentions": msg(
    "Tag @Claude or @ChatGPT in any PDF comment to summarize clauses, flag risks, or draft redlines in place.",
  ),
  "pdfcraft-find-blanks": msg(
    "Select likely blank backs in a duplex scan so you can review and delete them together.",
  ),
  "pdfcraft-find-duplicates": msg(
    "Select repeated pages for review and keep the first copy of each.",
  ),
  "pdfcraft-interleave-scans": msg(
    "Combine a stack of fronts and a reversed stack of backs into one correctly ordered PDF.",
  ),
  "pdfcraft-split-spreads": msg(
    "Turn a scan with two book pages per image into individually readable pages in order.",
  ),
  "jspaint-mirror-brush": msg(
    "Paint symmetrical shapes in one stroke with horizontal or vertical brush mirroring.",
  ),
  "jspaint-tile-preview": msg(
    "Preview seamless patterns in a live 3x3 grid while painting the center tile.",
  ),
  "deckcraft-estimate-pacing": msg(
    "Spot slides whose speaker notes take longer to read than the time you set.",
  ),
  "deckcraft-flag-overflow": msg(
    "Jump to text boxes that still spill past their edges after auto-fit.",
  ),
  "wordcraft-find-repeats": msg("Jump between copies of the same paragraph in your document."),
  "wordcraft-check-acronyms": msg("Find acronyms used before you spell them out."),
  "designcraft-size-cover": msg(
    "Calculate the spine, folds and full cover size for a perfect-bound book.",
  ),
  "designcraft-weigh-copies": msg("Estimate the paper weight of one copy or a whole print run."),
  "cadcraft-total-paths": msg(
    "Add up path lengths by layer and copy the totals for a cutting estimate.",
  ),
  "cadcraft-group-circles": msg("Compare circle diameters and copy center coordinates by layer."),
  "filmcraft-copy-chapters": msg(
    "Preview timeline markers as YouTube chapters and copy the timestamps.",
  ),
  "filmcraft-zoom-clicks": msg(
    "Turn recorded clicks into editable zoom keyframes on a video clip.",
  ),
  "soundcraft-select-alternates": msg(
    "Select every other hit of each MIDI pitch to adjust its velocity.",
  ),
  "soundcraft-strum-chords": msg(
    "Stagger MIDI chord notes from low to high or high to low in one edit.",
  ),
  "materialcraft-find-dead-ends": msg("Jump to branches that never reach a material output."),
  "materialcraft-trace-impact": msg(
    "See the shortest path from a selected node to each output it affects.",
  ),
  "effectcraft-find-gaps": msg("Jump to frames in the work area with no enabled visual layer."),
  "effectcraft-find-busy-frames": msg(
    "Jump to the busiest spans and see which visible layers overlap.",
  ),
  "gridcraft-unpivot-columns": msg(
    "Turn columns into rows on a new sheet. Keep the original intact.",
  ),
  "gridcraft-compare-sheets": msg(
    "Compare two sheets cell by cell and highlight changed, added, and removed values right on the grid.",
  ),
  "notecraft-show-backlinks": msg(
    "Open referring paragraphs from other pages in your notebooks that link to the current page.",
  ),
  "notecraft-find-broken-links": msg(
    "Scan your notebooks from search and list unresolved local link targets without creating new pages.",
  ),
  "mailcraft-split-inbox": msg(
    "Separate mailing lists and automated notices from direct conversations inside your Inbox.",
  ),
  "mailcraft-check-audience": msg(
    "Highlight recipients added since the previous reply alongside external and lookalike checks on Reply All.",
  ),
  "vectorcraft-compare-gaps": msg(
    "Mark the one uneven gap in a row of selected shapes right on the canvas.",
  ),
  "vectorcraft-flag-fractional-edges": msg(
    "List shapes whose edges land between whole pixels at your export scale before you export.",
  ),
  "lightcraft-focus-peaking": msg("Highlight sharp edges to check focus."),
  "lightcraft-blink-compare": msg(
    "Flip between two shots at the exact same pan and zoom so small focus and exposure shifts stand out.",
  ),
  "lightcraft-darkroom": msg(
    "A charcoal theme with rounded floating panels, a slim tool rail and pink accents. Switch back to Charcoal at any time.",
  ),
  "solidcraft-check-bed-fit": msg(
    "Test a solid in all six axis orientations against your printer volume and edge clearance.",
  ),
  "solidcraft-compare-blanks": msg(
    "Compare rectangular billet and round bar stock, allowance, volume removed, and yield per solid.",
  ),
  "texturecraft-check-seams": msg(
    "Compare opposite edges of a composed channel against nearby gradients and mark the worst wrap seams.",
  ),
  "texturecraft-budget-maps": msg(
    "Estimate delivery memory by set and channel with mip levels, comparing full and half resolution formats.",
  ),
  "pdfcraft-ocr": msg("Check what changed and replace only the words you choose."),
  "posthog-pin-baseline": msg(
    "Pin the numbers on a dashboard and see how much each one changes after a refresh.",
  ),
  "hyperframes-zoom-clicks": msg("Zoom in on clicked controls using a recording’s click log."),
  "hyperframes-copy-chapters": msg(
    "Paste a finished list of chapter titles and timestamps straight into a video description.",
  ),
  "hyperframes-narration": msg("Listen to a new take and update the audio and caption together."),
  "opendaw-select-alternates": msg(
    "Select every second hi-hat in one move and soften the offbeats together.",
  ),
  "opendaw-strip-silence": msg(
    "Cut the dead air between vocal takes while keeping every phrase on the beat.",
  ),
  "opendesign-check-tap-targets": msg(
    "Choose 24 or 44 px, then step through the highlighted controls without changing your design.",
  ),
  "presenton-flag-overflow": msg(
    "See which lines run past the edge of a slide or text box. Press Escape to return to your starting slide.",
  ),
  "actual-budget-check-balances": msg(
    "Compare YNAB account balances with transaction totals before importing a file.",
  ),
  "actual-budget-find-repeats": msg(
    "Review transactions with the same account, payee, date and amount.",
  ),
  "pireel-import-captions": msg("Bring an SRT file onto the timeline as editable captions."),
  "pireel-correct-all": msg(
    "Correct a name or phrase across captions without changing their timing.",
  ),
  "squoosh-batch": msg("Compare a set of photos and save the finished JPEGs together."),
  "squoosh-crop-freely": sourcePackages["squoosh-crop-freely"].manifest.description,
  "squoosh-choose-background": msg(
    "Put a transparent logo on the exact brand color before exporting a JPEG.",
  ),
  "squoosh-limit-size": msg(
    "Fit a JPEG under a size limit, such as 50 KB, without guessing at the quality slider.",
  ),
  "squoosh-presets": msg(
    "Pick a recipe for web images, avatars or social posts, then fine-tune the quality.",
  ),
  "posthog-rotate-dashboards": msg(
    "Open Fullscreen and choose Rotate dashboards. Pick dashboards from this project and show each for 30 seconds, 60 seconds or 2 minutes. Each keeps its own filters. Press Escape to stop.",
  ),
  "opencode-review": msg(
    "Mark a file as reviewed to jump to the next unreviewed file. New edits clear its mark.",
  ),
  "opencode-diff-bookmarks": msg(
    "Pin diff hunks to revisit and track reviewed files across your workspace.",
  ),
  "mailspring-palette": msg("Type an action and apply it to the selected message."),
  "mailspring-split-inbox": msg(
    "Switch from a crowded inbox to conversations with people while newsletters wait in their own view.",
  ),
  "mailspring-check-recipients": msg(
    "Catch a reply headed to the whole group and switch to the sender before sending.",
  ),
  "mailspring-smart-followups": msg(
    "Flag sent threads still awaiting a reply with one-click snooze or follow-up draft.",
  ),
  "excalidraw-paste-table": msg(
    "Turn copied spreadsheet cells into an editable whiteboard table in one paste.",
  ),
  "excalidraw-insert-equation": msg(
    "Type a LaTeX fraction and get a sharp equation you can reopen and edit on the board.",
  ),
  "excalidraw-agent-mentions": msg(
    "Drop a comment pin on any diagram and tag @Claude or @ChatGPT to redraw flows or add missing steps.",
  ),
  "excalidraw-export-grid": msg(
    "Keep the graph paper behind a floor plan when saving it as a PNG.",
  ),
  "excalidraw-highlight-words": msg(
    "Mark just the deadline in yellow without breaking a paragraph into separate boxes.",
  ),
  "excalidraw-select-branch": msg(
    "Move an entire decision branch in one drag without disturbing the rest of the flowchart.",
  ),
  "excalidraw-tidy-diagram": msg(
    "Turn a tangled flowchart into readable rows while keeping its arrows attached.",
  ),
  "super-productivity-focus3": msg(
    "Pin up to three tasks in Today and fold the rest away without hiding urgent work.",
  ),
  "super-productivity-freshstart": msg("Move missed plans together without changing deadlines."),
  "super-productivity-quick-capture": msg(
    "Type a task, date, #project and duration in one line. Press Enter to save.",
  ),
  "figcraft-pdf-page-order": msg(
    "Choose frames and set their order in one PDF without moving them on the canvas.",
  ),
  "figcraft-merge-shades": msg(
    "Turn six nearly identical grays into one consistent fill across the selection.",
  ),
  "figcraft-classic": msg(
    "Find Classic UI under View → Panels. Tools dock across the top, with Layers on the left and Design on the right.",
  ),
  "figcraft-swatch-pinning": msg(
    "Right-click a swatch to pin or unpin it. Pinned colors come first in every file.",
  ),
  "figcraft-simulate-colorblindness": msg(
    "See which red and green chart lines become indistinguishable without changing a single fill.",
  ),
  "figcraft-export-presets": msg("Add 1x, 2x and 3x PNG exports together, or choose SVG or WebP."),
  "figcraft-compare-gaps": msg("Spot the one uneven gap in a row of cards."),
  "figcraft-stress-test-text": msg(
    "Stretch labels by 35% to see which buttons break when the design gets translated.",
  ),
  "figcraft-check-tap-zones": msg(
    "Highlight undersized prototype hotspots and overlapping hit areas in Dev Mode.",
  ),
  "figcraft-explode-layers": msg(
    "Tilt the current frame in 3D on the canvas and spread its layers with soft shadows to inspect and select buried layers without changing the document. Shift+U does the same as Shift+3, for Mac keyboard layouts where Shift+3 already has another job (Hungarian, Bulgarian – Standard, Canadian – PC, Thai – Pattachote, Polish – QWERTZ and Dvorak – Left-Handed).",
  ),
  "excalidraw-code": msg(
    "Choose Code window, paste your code and pick a language. Double-click the block to edit it again.",
  ),
  "photocraft-history": msg(
    "Pin a state in History, then drag the divider to compare it with your current image.",
  ),
  "photocraft-separate-texture": msg(
    "Move the radius slider until skin texture separates from skin tone, then retouch either layer independently.",
  ),
  "photocraft-layer-names": msg(
    "Replace a phrase across selected layer names without changing the text on your canvas.",
  ),
  "photocraft-check-fringes": msg(
    "Inspect translucent mask edges on dark and light matte previews to spot halo fringes.",
  ),
  "openpencil-agent-mentions": msg(
    "Tag @Claude or @ChatGPT on a design pin. Read the reply there and choose which changes to apply.",
  ),
  "openpencil-spacing-guides": msg("Spot the one uneven gap in a row of cards."),
  "openpencil-remap-fonts": msg(
    "Switch a page to a new typeface and map missing Semibold to Medium in one pass.",
  ),
  "openpencil-stress-test-text": msg(
    "Stretch labels by 35% to see which buttons break when the design gets translated.",
  ),
  "openpencil-preview-breakpoints": msg(
    "See the same checkout at phone, tablet and desktop widths before a button wraps offscreen.",
  ),
  "openpencil-simulate-colorblindness": msg(
    "See which red and green chart lines become indistinguishable without changing a single fill.",
  ),
  "openpencil-export-sets": msg(
    "Add 1x, 2x and 3x PNGs plus SVG in one click. Export them together as a ZIP.",
  ),
  "openpencil-merge-shades": msg(
    "Turn six nearly identical grays into one consistent fill across the selection.",
  ),
  "openpencil-copy-all-text": msg(
    "Copy text from a frame or several layers in reading order, ready to paste anywhere.",
  ),
  "openslide-agent-mentions": msg(
    "Tag @Claude or @ChatGPT in a slide comment for suggestions about the selected text or region.",
  ),
  "openslide-skip-slides": msg(
    "Give the short version of a talk without deleting the technical slides from your deck.",
  ),
  "openslide-speaker-notes": msg("See which slides run long before you present."),
  "openslide-print-handouts": msg("Put three slides beside ruled note space on each PDF page."),
  "openslide-loop-slides": msg(
    "Let a product demo repeat on a booth screen while the opening slides play only once.",
  ),
  "openslide-speaker-teleprompter": msg(
    "Read scrolling speaker notes while keeping the next slide and elapsed time in view.",
  ),
  "opendesign-comments": msg(
    "Pin a question to a design and tag @Claude. The answer appears beside the element you asked about.",
  ),
  "presenton-comments": msg(
    "Review the slide text before sending your question to @Claude. Replies stay attached to that slide.",
  ),
  openpencil: msg(
    "OpenPencil is an open-source alternative to Figma for interface design, components and design systems. Open and save .fig, .pen and .sketch files locally on your Mac with no account required, complete with auto layout, CSS Grid and Tailwind code export.",
  ),
  opendesign: msg(
    "Review a prototype and pin questions to individual elements. This unofficial local build uses OpenDesign’s Apache-2.0 source.",
  ),
  openslide: msg(
    "Open Slide is an open-source presentation editor and an alternative to Keynote and PowerPoint where every slide is a real React component you can also edit visually. Arrange layouts on the canvas, add speaker notes and present full screen from a private local workspace.",
  ),
  presenton: msg(
    "Build a slide deck by hand or generate one with a model you configure. This unofficial local build uses Presenton’s Apache-2.0 source.",
  ),
  "super-productivity": msg(
    "Super Productivity is an open-source daily planner, to-do list and time tracker, an alternative to Todoist and Things for focused work. Organize projects, timebox your day and track estimates against actuals with all data kept locally and no account required.",
  ),
  pixelorama: msg(
    "Pixelorama is an open-source pixel art editor and sprite animation studio for characters, tilemaps and retro game assets. Paint with custom palettes and symmetry tools across layers, preview frame-by-frame motion with onion skins and export sprite sheets right in your workspace.",
  ),
  sculta: msg(
    "Sculta is a browser-based 3D modeling app for creating watertight mechanical parts, enclosures and printable objects from scripts or prompts. Inspect exact millimeter dimensions across shaded, wireframe and blueprint views, then export directly for 3D printing, web or CAD.",
  ),
  readest: msg(
    "Readest is an open-source ebook reader for EPUB and PDF books stored on your device. Customize typography, switch between scrolling and paged layouts and keep highlights, notes and bookmarks organized across your personal library.",
  ),
  marimo: msg(
    "marimo is an open-source reactive Python notebook, a modern alternative to Jupyter where editing one cell automatically updates every dependent cell. It runs locally in your browser via WebAssembly with interactive UI controls and exports as a standard Python file.",
  ),
  drawdb: msg(
    "drawDB is an open-source visual database diagram editor for designing entity-relationship schemas on an interactive canvas. Build tables, map key relationships and generate PostgreSQL or MySQL definitions locally with no account required.",
  ),
  figcraft: msg(
    "FigCraft is an open-source alternative to Figma for designing websites, apps and interactive prototypes. Lay out responsive screens with reusable components and design tokens locally on your Mac, then test user flows and inspect specs before writing code.",
  ),
  photocraft: msg(
    "PhotoCraft is an open-source alternative to Photoshop for photo editing, image compositing and graphic design. Work non-destructively with layers, masks and editable PSD files directly on your Mac with no subscription or cloud account required.",
  ),
  vectorcraft: msg(
    "VectorCraft is an open-source alternative to Illustrator for creating logos, icons, lettering and scalable vector artwork. Build crisp illustrations from editable paths, custom typography and reusable symbols locally on your Mac, ready for anything from business cards to billboards.",
  ),
  filmcraft: msg(
    "FilmCraft is an open-source alternative to Premiere Pro for editing multitrack video, sound and titles in one workspace. Cut raw footage on a responsive local timeline, match color across shots and balance dialogue with music right on your Mac.",
  ),
  lightcraft: msg(
    "LightCraft is an open-source alternative to Lightroom for organizing shoots and developing RAW photographs. Rate frames, apply non-destructive adjustments and sync edits across an entire session locally on your Mac while keeping every original file untouched.",
  ),
  pdfcraft: msg(
    "PdfCraft is an open-source alternative to Adobe Acrobat for reading, reviewing and assembling PDF documents. Mark up drafts with threaded comments, reorganize or merge pages and protect files with a password locally without returning to the source apps.",
  ),
  effectcraft: msg(
    "EffectCraft is an open-source alternative to After Effects for motion graphics, animated titles and visual effects compositing. Animate layered footage, typography and 3D cameras with keyframe curves and expressions locally on your Mac, then queue compositions for rendering.",
  ),
  designcraft: msg(
    "DesignCraft is an open-source alternative to InDesign for laying out books, magazines, reports and multi-page publications. Flow text cleanly across columns and pages with master layouts, precise typography and print-ready output running locally on your Mac.",
  ),
  wordcraft: msg(
    "WordCraft is an open-source alternative to Microsoft Word for drafting essays, reports and long documents. It pairs familiar ribbon controls and Word file support with tracked changes, citations and mail merge right on your Mac.",
  ),
  soundcraft: msg(
    "SoundCraft is an open-source alternative to Logic Pro and Audition for multitrack recording, MIDI composition and audio mixing. Capture live takes alongside software instruments, shape performances in the piano roll and export finished mixes or stems locally on your Mac.",
  ),
  deckcraft: msg(
    "DeckCraft is an open-source alternative to PowerPoint for designing and delivering slide decks. Combine themes, charts, tables and custom layouts locally, then present full screen or save PowerPoint files to share with anyone.",
  ),
  cadcraft: msg(
    "CADCraft is an open-source alternative to AutoCAD for drafting precise 2D floor plans, technical details and measured layouts. Draw with exact coordinates, snaps and command-line input locally on your Mac, then print scaled sheets or exchange DXF files.",
  ),
  gridcraft: msg(
    "GridCraft is an open-source alternative to Excel for organizing data, building budgets and modeling scenarios. Formulas, pivot tables and live charts stay connected to your cells locally, turning raw tables into clear reports.",
  ),
  texturecraft: msg(
    "TextureCraft is an open-source alternative to Substance Painter for painting 3D models, game props and digital sets. Paint directly onto meshes in layers with physically based surface controls, geometry masks and texture baking locally on your Mac.",
  ),
  materialcraft: msg(
    "MaterialCraft is an open-source alternative to Substance Designer for authoring procedural materials like wood, stone, fabric and metal. Build node graphs with live 3D lighting previews locally on your Mac, then tweak parameters to generate endless variations and texture maps.",
  ),
  solidcraft: msg(
    "SolidCraft is an open-source alternative to SolidWorks and Fusion for parametric 3D mechanical design and physical parts. Turn constrained sketches into editable solids locally on your Mac, with full feature history so changing one dimension updates every dependent feature.",
  ),
  notecraft: msg(
    "NoteCraft is an open-source alternative to OneNote for keeping freeform notes, sketches and reference files together. Mix typed text, drawings and PDFs on any page.",
  ),
  mailcraft: msg(
    "MailCraft is an open-source alternative to Outlook that unites email, calendar, contacts and tasks in one desktop window. Triage messages with a classic three-pane layout, inbox rules and fast search while keeping appointments and follow-ups in view.",
  ),
  anicraft: msg(
    "AniCraft is an open-source alternative to Adobe Animate for 2D cartoons, character animation and motion graphics. Draw vector artwork on a layered timeline locally on your Mac, combining frame-by-frame onion skinning with smooth keyframe tweening and motion guides.",
  ),
  fontcraft: msg(
    "FontCraft is a local font manager for organizing typefaces across brands, publications and digital products. Bring your font folders into one visual library on your Mac to compare families side by side, inspect character coverage and curate project shortlists.",
  ),
  loopcraft: msg(
    "LoopCraft is an open-source alternative to FL Studio for producing beats, melodies and loop-based tracks. Build drum patterns in a live channel rack, compose chords in the piano roll and arrange full songs with mixing automation locally on your Mac.",
  ),
  stencilcraft: msg(
    "StencilCraft is a vector design app for creating stencils ready for laser, vinyl and blade cutters. Plan lettering and patterns locally on your Mac with automatic bridge placement, kerf compensation and section tiling so every cut holds together cleanly.",
  ),
  markmap: msg(
    "Markmap is an open-source mind-mapping tool that transforms plain Markdown outlines into interactive visual trees. Headings and nested lists become collapsible branches with code and links intact, so you can explore complex topics without manual layout.",
  ),
  opencut: msg(
    "OpenCut Classic is an open-source browser-based video editor for assembling short videos from clips, images and audio. Trim shots, adjust playback speed, layer titles over footage and export finished edits directly from a lightweight local timeline.",
  ),
  mermaid: msg(
    "Mermaid Live Editor is an open-source diagramming tool that turns concise text definitions into flowcharts, sequence diagrams and Gantt charts. Edit syntax beside a live preview with automatic layout and export clean SVGs for documentation.",
  ),
  skyline: msg(
    "Skyline is an open-source Telegram client that adds a private Claude panel right beside the message composer. Chat normally with your Telegram account while asking Claude questions in isolation, with nothing from your chats shared or posted automatically.",
  ),
  squoosh: msg(
    "Squoosh is an open-source image compressor for shrinking photos and web graphics while keeping tight control over visual quality. Process images locally on your device, test formats and resize settings, and drag a live split divider to inspect compression artifacts.",
  ),
  plannotator: msg(
    "Plannotator is a local Markdown plan reviewer for reading proposals, revising text and attaching inline comments before work begins. Highlight specific passages to flag questions or suggest changes, then collect all review notes into one shareable summary.",
  ),
  worldmonitor: msg(
    "World Monitor is a live global intelligence dashboard that maps breaking news, weather, trade routes and economic data in one interactive view. Zoom into any region, toggle contextual layers and compare multi-source headlines without switching maps.",
  ),
  jsoncrack: msg(
    "JSON Crack is an open-source visual explorer that turns nested JSON, YAML, CSV and XML files into interactive node graphs. Inspect API responses, validate syntax, query fields with JSONPath and generate TypeScript types or JSON Schema in one view.",
  ),
  stackedit: msg(
    "StackEdit is an open-source Markdown editor for articles, documentation and technical notes. Write with formatting controls or raw syntax beside a synchronized live preview, then export clean HTML or sync drafts with your cloud storage.",
  ),
  svgedit: msg(
    "SVG-Edit is an open-source vector drawing editor for creating crisp icons, diagrams and web illustrations directly in SVG format. Import existing graphics or sketch new paths without writing code, then save clean SVG files that stay sharp at any size.",
  ),
  jspaint: msg(
    "JS Paint is an open-source recreation of classic Microsoft Paint for quick sketches, pixel art and lightweight image edits. It pairs the familiar toolbox and color palette with modern conveniences like transparency support and branching undo history right in your workspace.",
  ),
  graphviz: msg(
    "Graphviz Online is an open-source graph visualizer that turns DOT text descriptions into structured diagrams for dependencies, networks and org charts. Write node relationships beside a live preview while the layout engine positions every shape automatically.",
  ),
  drawio: msg(
    "Draw flowcharts and network diagrams offline on an Apple silicon Mac. Save diagrams locally and share them as images or PDFs.",
  ),
  excalidraw: msg(
    "Excalidraw is an open-source virtual whiteboard and an alternative to Miro and FigJam for sketching wireframes, architecture diagrams and workshop ideas. Its hand-drawn look keeps early plans loose, so teammates focus on the idea while it is still easy to change.",
  ),
  t3: msg`${{ appName: T3_APP_NAME }} is an open-source workspace that brings AI coding agents, project files and Git together in one window. Run tasks in parallel across isolated Git worktrees, follow edits live and review diffs beside the conversation.`,
  "appflowy-agent-mentions": msg(
    "Tag @Claude or @ChatGPT in a note or comment on selected text. Press Command + Return to review and send.",
  ),
  "appflowy-export-markdown": msg(
    "Turn a folder of notes into readable Markdown files without opening each page.",
  ),
  appflowy: msg(
    "AppFlowy is an open-source alternative to Notion for notes, structured documents and databases. Organize pages into grids, boards and calendars inside a private local workspace on your Mac with no account or server required.",
  ),
  posthog: msg(
    "PostHog is a product analytics suite for exploring dashboards, funnels and session insights from your PostHog Cloud project. This local build lets you ask @Claude about any selected chart.",
  ),
  "univer-agent-mentions": msg(
    "Tag @Claude or @ChatGPT in any cell comment to debug formulas, clean columns, or explain numbers in place.",
  ),
  "univer-formula-auditor": msg(
    "Trace a formula step by step and highlight the cells it uses and affects.",
  ),
  "univer-unpivot-columns": msg(
    "Turn twelve monthly columns into a clean list of dates and sales with each customer still attached.",
  ),
  "univer-match-names": msg(
    "Pair 'Acme, Inc.' with 'ACME Incorporated' across two lists and leave ambiguous matches for review.",
  ),
  "univer-compare-sheets": univerCompareSheetsDescription,
  "univer-split-rows": msg(
    "Turn a comma-separated guest list into one row per person with the event details copied down.",
  ),
  "univer-quick-pivot": msg("Turn a sales sheet into totals by region and month in one click."),
  "univer-keep-latest": msg("Keep the newest row for each ID and save older rows for reference."),
  "univer-highlight-duplicates": msg(
    "Spot repeated values or rows and copy clean data to a new sheet.",
  ),
  univer: msg(
    "Univer Sheets is an open-source alternative to Excel for building formatted spreadsheets directly on your Mac. Work with formulas, filters, sorting and cell comments while every finished edit saves locally with no account required.",
  ),
  mailspring: msg(
    "Mailspring is an open-source desktop email client that syncs multiple IMAP accounts and stores your mail locally on your Mac. Read conversations as clean threads, move quickly with keyboard shortcuts and keep full control of your inbox data.",
  ),
  genoffice: msg(
    "GenOffice is a free, open-source office suite and an alternative to Microsoft Office for documents, spreadsheets and slides. It opens and saves .docx, .xlsx and .pptx files in its own Mac window, built on this Mac and kept apart from any GenOffice you already have.",
  ),
  dbeaver: msg(
    "DBeaver is a free, open-source database client and an alternative to TablePlus and DataGrip for browsing tables, writing SQL and moving data. One window connects to PostgreSQL, MySQL, SQLite, DuckDB and over a hundred other databases without touching your existing DBeaver connections.",
  ),
  "zen-arc-command-chrome": msg(
    "Get the Arc Browser feel in Zen: a floating command bar over a full-bleed page and a sidebar that appears only when you reach for it. Turn it off to bring back your previous Zen layout exactly.",
  ),
  "zed-cursor-mode": msg(
    "Make Zed feel instantly familiar when switching from Cursor. Installs matte obsidian Cursor Dark Midnight and crisp Cursor Light themes that follow macOS appearance automatically, tunes tabs, indent guides and editor spacing, switches base_keymap to VSCode and wires Cmd+Shift+P, Cmd+P, Cmd+B, Cmd+J, Cmd+L, Cmd+I and Cmd+K for Command Palette, Quick Open, sidebar, terminal, Agent Panel and Inline Assistant. Turn it off anytime to restore your previous theme, keymap and settings cleanly.",
  ),
  "zed-compare-syntax": msg(
    "Diff the active file by syntax instead of raw lines so reformatting, line wraps, quote style, semicolons and trailing commas disappear and only real expression changes stand out. Press Opt+Shift+Cmd+D or run Compare syntax from Zed's task runner to compare the current file against git HEAD using Difftastic when installed or a built-in structural AST diff for TypeScript, JavaScript, JSON, CSS and HTML with zero extra setup. Turn it off to remove the shortcut, task and helper cleanly.",
  ),
  "zed-open-workspace": msg(
    "Open a VS Code .code-workspace file in Zed and load every local project folder together in one multi-folder window. Press Opt+Shift+Cmd+O or run Open workspace from Zed's task runner to open the active .code-workspace file or choose one from Finder. Supports JSON and JSONC comments, relative paths and file:// links while cleanly skipping remote URIs, missing folders and VS Code-only settings. Turn it off to remove the shortcut, task and helper cleanly.",
  ),
  "zed-minimal-focus": msg(
    "Strip Zed down to the code, with no tab bar, breadcrumbs, scrollbars, gutter icons or extra panel buttons, for a calmer editor than VS Code or Cursor. Turn it off and every setting returns to what it was.",
  ),
  "rscode-pr-map": msg(
    "See a whole pull request or Git range as a folder-grouped treemap inside RSCode so the largest files stand out at a glance. Press Ctrl+Cmd+M to inspect a local Git range, working tree changes or a public GitHub PR URL, click any tile to open RSCode’s native diff editor, mark files reviewed with Opt+Cmd+R and step through unreviewed files with Opt+] and Opt+[. Turn it off to remove the extension cleanly.",
  ),
  "rscode-peel-stack": msg(
    "Read a multi-commit or multi-branch stack as one combined diff, then peel out individual layers with the Up and Down arrow keys. Press Ctrl+Cmd+K to open a commit range or comma-separated branch chain, spot files touched again by later layers, inspect inline diff hunks and jump straight into RSCode’s native diff editor. Turn it off to remove the extension cleanly.",
  ),
  "lapce-modal-editing": msg(
    "Edit with Vim keybindings in Lapce, a fast native editor, without learning a new set of shortcuts. A mode indicator shows when you are in normal or insert mode. Turn it off to return to standard editing.",
  ),
  "codeedit-focused-defaults": msg(
    "Keep CodeEdit centered on the code: no minimap, dimmed inactive splits and an 80-column guide. Turn it off and every setting returns to what it was.",
  ),
  "compositor-navigator": msg(
    "Keep your place when you zoom into a large image. Compositor shows a small map of the whole canvas once you pass 300% zoom, so you can jump anywhere without zooming back out.",
  ),
  "rustyfiles-adaptive-layout": msg(
    "Folders full of photos and videos open as large tiles, while everything else keeps the regular list. Turn it off to use one layout everywhere.",
  ),
  "dbeaver-compare-results": msg(
    "Find added, removed and changed cells across two open SQL results.",
  ),
  "dbeaver-copy-mermaid": msg(
    "Paste an editable database relationship diagram straight into a README.",
  ),
  zen: msg(
    "Zen is an open-source, Firefox-based alternative to Arc and Chrome built around vertical tabs and dedicated project workspaces. Compare pages side by side in Split View, preview links in floating windows or pair browsing with Agent Native inside an isolated profile that never touches your regular setup.",
  ),
  brave: msg(
    "Brave is an open-source, privacy-focused alternative to Chrome that blocks ads and cross-site trackers out of the box. Fine-tune Shields per site, compare open tabs with Agent Native and browse inside an isolated profile separate from your everyday tabs.",
  ),
  zed: msg(
    "Zed is a fast, native open-source code editor built in Rust, an alternative to VS Code and Cursor with GPU-accelerated rendering and built-in Git. It runs the verified official macOS release in an isolated profile, so your personal Zed settings stay untouched.",
  ),
  rscode: msg(
    "RSCode rebuilds Visual Studio Code in Rust with GPUI while running unmodified VS Code extensions from Open VSX, with no Microsoft services, telemetry or built-in AI. It runs the verified official Apple silicon macOS 13+ release in an isolated profile so your personal RSCode or VS Code setup stays untouched.",
  ),
  lapce: msg(
    "Lapce is a lightning-fast, open-source code editor written in Rust, an alternative to VS Code and Sublime Text with built-in Vim controls and language server support. It runs the verified official Apple silicon release in an isolated profile, so your personal Lapce settings stay untouched.",
  ),
  codeedit: msg(
    "CodeEdit is an open-source, native macOS code editor written in Swift, an alternative to Xcode and VS Code with a project navigator, tabs, splits and an integrated terminal. It runs the verified official release in an isolated profile, so your personal CodeEdit settings stay untouched.",
  ),
  compositor: msg(
    "Compositor is a native macOS image editor with an infinite, zoomable canvas, an alternative to Photoshop and Pixelmator for layering and arranging images. It runs the verified official release in an isolated profile, so your personal Compositor files and settings stay untouched.",
  ),
  bruno: msg(
    "Build and test API requests in Bruno and keep collections in Git. Optional menu bar tools compare JSON exports locally.",
  ),
  rustyfiles: msg(
    "RustyFiles is a native macOS file manager, an alternative to Finder with tiles, a path bar and fast folder browsing. This beta runs the verified official release in an isolated profile, with nearby sharing and automatic organization left off.",
  ),
  "ghostty-toggle-tabs": msg(
    "Press ⌘B to return to the last tab you used in this window. Press it again to switch back, even while a command is running.",
  ),
  ghostty: msg(
    "Ghostty is a fast, native macOS terminal built in Zig, an alternative to iTerm2 and Terminal with GPU acceleration, tabs and splits. It runs the verified official release with its own isolated configuration, so your personal Ghostty settings stay untouched.",
  ),
  hyperframes: msg(
    "HyperFrames is a video editor for building product demos, explainers and data-driven clips with HTML, CSS and JavaScript. Combine recorded footage, audio and captions with brand-accurate web graphics on a local timeline and scrub through edits in real time.",
  ),
  opendaw: msg(
    "openDAW is a free, open-source desktop digital audio workstation built as an alternative to Ableton Live, Logic Pro and GarageBand. Arrange multitrack clips, edit melodies in the piano roll, and mix built-in synthesizers, samplers and mastering effects with a 48 kHz WebAssembly AudioWorklet engine.",
  ),
  affine: msg(
    "AFFiNE is an open-source, privacy-focused workspace for docs, whiteboards and databases. This edition keeps a local workspace on your device.",
  ),
  "actual-budget": msg(
    "Give each category a monthly amount and see what rolls over. Import a YNAB budget or start with the built-in demo.",
  ),
  pireel: msg(
    "Pireel is an open-source video editor with a canvas, timeline, captions and asset library. Import clips, trim and arrange them, style captions, and export an MP4 or a timeline for Premiere and DaVinci Resolve, all on this Mac.",
  ),
  immich: msg(
    "Immich is an open-source alternative to Google Photos. Search photos by what is in them, group them by face, see where they were taken on a map and share albums, in a library that stays on this computer.",
  ),
  hex: msg(
    "Hex turns speech into text on your Mac. Hold your shortcut to dictate, then release it to insert the text at the cursor.",
  ),
  openwhispr: msg(
    "Choose on-device setup to transcribe without an account. In Speech to Text, set Audio Upload to Local and choose a downloaded model before importing a recording.",
  ),
  anarlog: msg(
    "Turn a meeting recording into a transcript and a summary on your Mac. Export the summary, transcript and memo together as Markdown to use both review tools.",
  ),
  meetily: msg(
    "Import a recording for a timestamped transcript and an optional local summary. Check names and task assignments against the recording.",
  ),
  musescore: msg(
    "MuseScore Studio is a free, open-source music notation and engraving suite built as an alternative to Sibelius, Finale and Dorico. Write full orchestral scores, lead sheets and guitar tablature with live playback inside an isolated Apple silicon profile.",
  ),
  handy: msg(
    "Download a speech model once to dictate offline or transcribe audio files on your Mac with Handy. Paste a result from History or choose a Handy JSON file to edit a copy.",
  ),
  helio: msg(
    "Helio is a free, open-source linear music sequencer and piano roll alternative to FL Studio and Logic Pro for sketching melodies and harmonic arrangements. Organize multi-track MIDI ideas with real-time scale highlighting and built-in versioning inside an isolated Apple silicon profile.",
  ),
  kdenlive: msg(
    "Kdenlive is a free, open-source multitrack video editor. Save first so the optional mods can trim pauses or make a vertical video from a copy of your last saved project.",
  ),
  shotcut: msg(
    "Shotcut is a free, open-source video editor. Save first so the optional mods can trim pauses or make a vertical video from a copy of your last saved project.",
  ),
  gimp: msg(
    "GIMP is a free, open-source photo editor and graphic design alternative to Adobe Photoshop. Retouch images with layers, masks, non-destructive filters and batch scripts in a separate workspace on your Mac.",
  ),
  inkscape: msg(
    "Inkscape is a free, open-source vector drawing app and alternative to Adobe Illustrator. Create logos, icons, diagrams and multipage SVG artwork with live path tools and clean PDF export.",
  ),
  "material-maker": msg(
    "Material Maker is a free, open-source material authoring app and alternative to Substance 3D Designer. Connect pattern and noise blocks to design textures with live 3D previews and exports for Godot, Unity and Unreal.",
  ),
  frescobaldi: msg(
    "Frescobaldi is a free, open-source text editor for writing LilyPond sheet music as an alternative to Sibelius. Type scores with syntax highlighting, a Score Wizard and a linked PDF preview beside your text.",
  ),
  audacity: msg(
    "Audacity is a free, open-source multitrack audio editor and recorder built as an alternative to Adobe Audition and GarageBand. Trim clips, shape waveforms and apply built-in effects offline inside a sandboxed Apple silicon workspace with external plug-ins and cloud sharing off.",
  ),
  mixxx: msg(
    "Mixxx is a free, open-source DJ performance suite built as an alternative to Serato DJ, Rekordbox and Traktor. Beatmatch across dual decks with live waveforms, cue points, loops and BPM sync in a dedicated offline library.",
  ),
  libreoffice: msg(
    "LibreOffice is a free, open-source office suite and an alternative to Microsoft Excel and Word for spreadsheets, documents and presentations. Work locally with Calc, Writer, Impress and Draw on ODF and Office formats inside an isolated Apple silicon profile.",
  ),
  freecad: msg(
    "FreeCAD is a free, open-source parametric 3D CAD modeler and an alternative to SOLIDWORKS for mechanical parts, assemblies and CAM toolpaths. Edit constrained sketches, feature histories and STEP or STL exports locally inside an isolated Apple silicon profile.",
  ),
  thunderbird: msg(
    "Thunderbird is a free, open-source desktop email, calendar and RSS client, an alternative to Gmail and Outlook for managing multiple accounts locally. Organize mail across IMAP folders, schedules and address books inside a separate profile that never opens or changes your existing Thunderbird mail.",
  ),
  zettlr: msg(
    "Zettlr is a free, open-source Markdown editor and an alternative to Typora for notes, technical writing and academic papers. Organize folders of plain Markdown files with Zettelkasten links, Zotero citations and Pandoc exports inside an isolated Apple silicon profile.",
  ),
  mucommander: msg(
    "muCommander is a free, open-source dual-pane file manager and an alternative to Finder for fast keyboard-driven file transfers. Browse local folders, ZIP archives and remote SFTP or SMB servers side by side inside an isolated Apple silicon profile.",
  ),
  syncthing: msg(
    "Syncthing is an open-source, peer-to-peer file sync tool and a private alternative to Dropbox and iCloud Drive that keeps folders updated directly between your devices. Transfers are encrypted, and nothing is shared or announced on the network until you add folders yourself.",
  ),
  dbgate: msg(
    "DbGate is an open-source database client for PostgreSQL, MySQL, MariaDB, SQLite, SQL Server and MongoDB, an alternative to DBeaver and TablePlus. Browse and edit table data, write SQL with autocomplete and export results, with connections saved in a private folder on your Mac.",
  ),
  memos: msg(
    "Memos is an open-source quick-capture notebook, a lightweight alternative to Apple Notes and Obsidian for short thoughts, snippets and daily logs. Tag entries with hashtags, attach files and search everything instantly in a private local database with no server to host.",
  ),
  comfyui: msg(
    "ComfyUI is an open-source node-based studio for building custom image generation and photo editing workflows on a visual canvas. All workflows, outputs and model files stay in a private local folder on your Mac with nothing sent to the cloud.",
  ),
  "open-webui": msg(
    "Open WebUI is a free, self-hosted alternative to ChatGPT for chatting with local and hosted AI models. Connect your own models or API providers when you are ready, and keep every conversation, prompt and note in a private database on your Mac.",
  ),
  opencode: msg(
    "OpenCode is an open-source coding agent that reads, edits and runs code in your local projects while showing every step live. Connect your own AI provider API key and keep all keys and reviewable sessions in a private local profile.",
  ),
  "code-server": msg(
    "Open-source VS Code editor powered by code-server. Work in a local folder, run commands in the terminal and review Git changes in a private profile with Open VSX extensions.",
  ),
  openclaw: msg(
    "Chat with agents, inspect tool runs, and manage local sessions in OpenClaw. Scheduled tasks, chat app connections, and network discovery are unavailable in this version.",
  ),
  orca: msg(
    "Orca is a desktop workspace for running multiple coding agents in parallel, each with its own Git branch, terminal and conversation. Coordinate work across isolated Git worktrees locally or on remote machines and review every branch diff before merging.",
  ),
  "mail-2": msg(
    "Mail is an email workspace for Gmail and an alternative to Superhuman that brings important conversations to the front of a busy inbox. Triage threads quickly with keyboard shortcuts, keep full reply history in view and set follow-up reminders so nothing slips through.",
  ),
  "calendar-2": msg(
    "Calendar brings your Google Calendar schedule, meeting invitations and bookable hours into one clean workspace. Compare availability across teammates, edit single or recurring events and share booking links so guests can pick a time directly.",
  ),
  "content-2": msg(
    "Docs is an all-in-one workspace for writing documents, organizing a team wiki and tracking projects like Notion. Start with a private note, collaborate through inline comments and manage structured tasks in collections with status and due dates.",
  ),
  "slack-2": msg(
    "Team Chat brings your Slack channels, direct messages and threads into a calmer, priority-first workspace. Catch up on important conversations first, reply with the full thread beside the channel and keep read status and reactions synced with Slack.",
  ),
  "merge-2": msg(
    "Merge is a focused code review inbox for GitHub pull requests that unifies review queues, discussions, file diffs and CI checks across repositories. Triage pull requests by priority or repository and jump straight from comments to exact lines of code.",
  ),
  clips: msg(
    "Clips is a screen recorder and an alternative to Loom for sharing walkthroughs, product demos and asynchronous feedback. Capture your screen with a camera overlay, trim recordings and let teammates jump straight to any moment using searchable transcripts and chapters.",
  ),
  design: msg(
    "Agent-Native Design is an infinite canvas for prototyping and refining interactive web apps from a prompt, visual reference or HTML page. Compare variations side by side, edit layout and styling directly on the canvas and export working project files for development.",
  ),
  "local-assistant-mentions": msg(
    "Type @ in a Docs comment or Team Chat thread and choose a desktop assistant. Posting the mention opens a discussion with that assistant and prepares a reply for you to review.",
  ),
  "calendar-conflict-preview": msg(
    "Open an overlapping event to see what conflicts with it. Try another time on the week grid before changing the invitation.",
  ),
  "mail-unanswered-questions": msg(
    "A checklist above your draft shows which questions from the message you’ve answered and which still need a reply.",
  ),
  "merge-review-draft-tray": msg(
    "Open the tray to see your unsent comments grouped by file. Each draft shows the line of code it refers to.",
  ),
  "calendar-focus-blocks": msg(
    "Ask Calendar for focus time and it looks for a two-hour opening in your schedule. Check the suggested time in the event editor before saving the block.",
  ),
  "calendar-meeting-briefs": msg(
    "Request a private brief from a Calendar event. Read the event details and relevant context from connected apps together before you join the meeting.",
  ),
  "meetings-to-tasks": msg(
    "Send action items from saved meeting notes to Tasks for review. Check each proposal and decide which ones belong on your task list.",
  ),
  "mail-priority-inbox": msg(
    "Open your inbox to see conversations grouped by importance. Scan the highest priority group for messages that need a reply before moving on to the rest of your mail.",
  ),
  "mail-split-pane": msg(
    "Open a message on a wide screen to read it alongside your inbox. Pick another conversation from the list on the left to switch straight to it.",
  ),
  "mail-compose-dock": msg(
    "Start a new message and the draft opens in the lower-right corner of Mail. Keep the inbox visible as you write so you can check a subject or sender at a glance.",
  ),
  "slack-priority-feed": msg(
    "Open Priority in Team Chat to scan unread activity grouped by importance. Select a conversation to read and reply in its original channel or direct message.",
  ),
  "tasks-meeting-follow-ups": msg(
    "Review proposed follow-ups from meetings alongside your tasks. Accept or reject each new task or suggested edit before it changes your list.",
  ),
  inbox: msg`Open the inbox beside Settings in the ${{ appName: T3_APP_NAME }} sidebar. Choose Answer to jump to a question in its original chat. After you reply, the approval stays in your inbox until you handle it.`,
  sidebar: msg`Look below Search in the ${{ appName: T3_APP_NAME }} sidebar for chats waiting on you. Choose a row to jump to the question or approval in its original thread.`,
  rows: msg`Fit the thread title and time on one line in the ${{ appName: T3_APP_NAME }} sidebar. Pins, status and approvals stay visible. Project and computer names are hidden.`,
  titles: msg`When threads in different projects share a title, ${{ appName: T3_APP_NAME }} shows the project name beside each matching title in card view. Unique titles stay as they are.`,
  stay: msg(
    "Keep threads in the main sidebar list while agents work or wait for approval. Check the status on each row without following it into a separate Working section.",
  ),
  corners: msg`Give buttons and inputs tighter corners across ${{ appName: T3_APP_NAME }}. The shared corner radius changes from 0.5 rem to 0.25 rem, including controls in the sidebar and toolbar.`,
  scrollbar: msg`Make the scrollbars in ${{ appName: T3_APP_NAME }} ten pixels wide. The wider handle gives you more room to grab it with a pointer in long threads and lists.`,
  "zen-agent-split-view": msg(
    "Keep your full Agent Native chat tiled right beside Zen Browser, an open-source alternative to Arc, Chrome and Aside. Launch your isolated Zen profile and both windows snap side by side on macOS so you can research, ask questions and draft replies without switching spaces or maintaining a separate chat client.",
  ),
  "zen-ask-my-tabs": msg("Choose pages and edit exactly what goes to your assistant."),
  "zen-website-redesign": msg("Save a type size and contrast setting for one site."),
  "zen-tab-cleanup": msg("Close duplicate and idle tabs in one pass and restore them later."),
  "zen-snooze-tabs": msg(
    "Send a research tab away until tomorrow morning and have it reopen in its workspace.",
  ),
  "zen-link-scrolling": msg("Scroll two versions of a document together in split view."),
  "memos-carry-unfinished": msg("Copy unchecked tasks into a new memo linked to the original."),
  "memos-split-headings": msg("Review and create a linked memo for each Markdown heading."),
  "comfyui-compare-workflows": msg(
    "Open Workflow to compare seeds, steps, samplers and links with another JSON file.",
  ),
  "comfyui-trace-inputs": msg("Right-click a node to select all the nodes that feed into it."),
  "open-webui-compare-answers": msg(
    "See which words or lines changed between two replies to the same prompt.",
  ),
  "open-webui-collect-code": msg(
    "Download every code block in a reply as one Markdown file, in order.",
  ),
  "plannotator-check-overlaps": msg(
    "Mark a deletion and a comment on the same words, then choose Check overlaps in the Annotations header to jump between the clashing marks. Press Escape to clear the outline.",
  ),
  "plannotator-check-anchors": msg(
    "When a link points to a heading that does not exist, Check anchors appears beside Copy file. Choose it to open the Markdown with the broken link selected. Press Escape to clear it.",
  ),
  "svgedit-select-matching-paint": msg(
    "Select unlocked visible shapes with the same solid fill or stroke without touching gradients or inherited styles.",
  ),
  "svgedit-merge-shades": msg(
    "Preview similar fills on the canvas, then merge them in one undoable step.",
  ),
  "graphviz-trace-branch": msg(
    "Right-click any rendered node to dim unreachable nodes without rewriting your DOT source. Press Escape to clear.",
  ),
  "graphviz-shortest-route": msg(
    "Right-click a start node and pick a destination to highlight the fewest directed edges between them. Press Escape to clear.",
  ),
  "jsoncrack-create-patch": msg(
    "Open Tools to generate and export an RFC 6902 JSON Patch edit list against pasted JSON.",
  ),
  "jsoncrack-find-outliers": msg(
    "Right-click an array to jump to objects with missing keys or inconsistent value types. Press Escape to clear.",
  ),
  "dbgate-confirm-writes": msg(
    "Ask before DROP, TRUNCATE, or an UPDATE or DELETE without WHERE runs from a query.",
  ),
  "dbgate-explain-plan": msg(
    "Read the plan for a single SELECT on PostgreSQL, MySQL, MariaDB or SQLite without running it.",
  ),
  "openclaw-prompt-preflight": msg("Spot a risky action in your prompt before it runs."),
  "openclaw-session-brief-export": msg(
    "Take a clean summary of this session into another workspace.",
  ),
  "zen-smart-history": msg("Search a site within a date range from your keyboard."),
  "brave-ask-my-tabs": msg("Check the sources and wording before sharing a question."),
  "chrome-devtools": msg(
    "Chrome DevTools opens an isolated local page beside Chromium DevTools right inside Agent Native, or in a dedicated unprivileged window. Inspect DOM layout, computed styles, console logs and network requests on your localhost dev server without opening a remote debugging port or touching personal browser profiles.",
  ),
  storybook: msg(
    "Storybook connects directly to your running local Storybook server inside an isolated workspace tab, keeping your component stories, interactive controls and starter CSF3 examples right beside your coding agents. It verifies only the exact localhost URL you enter and never scans ports or executes project scripts automatically.",
  ),
  "chrome-devtools-responsive-bar": msg(
    "Switch between phone, tablet and full width. Check the local page for sideways overflow and see which elements extend past the edge.",
  ),
  "chrome-devtools-quick-ports": msg(
    "Speed up local web debugging with one-click localhost port presets for Vite (:5173), Next.js (:3000), Astro (:4321) and Storybook (:6006) right on the Chrome DevTools Connect screen. Clicking a chip fills the URL field without scanning ports or probing background servers.",
  ),
  "immich-rank-sharpness": msg(
    "See which near-duplicate has the clearest detail before choosing what to keep.",
  ),
  "immich-compare-details": msg(
    "Zoom into the same face in two photos at once and pick the better expression.",
  ),
  "syncthing-test-ignores": msg(
    "Paste relative paths in Ignore Patterns to see the first matching rule before saving.",
  ),
  "storybook-story-jump": msg(
    "Add a Quick Story Jump selector directly to the connected Storybook top bar, populated from your local Storybook's /index.json or /stories.json manifest. Switch between component stories in one click while keeping all navigation strictly locked to your localhost origin.",
  ),
  "storybook-viewport-bar": msg(
    "Choose a phone, tablet or full-width view and check the story for sideways overflow.",
  ),
  "openwhispr-transcript-corrections": msg(
    "Choose Transcript, then Share and export plain text. In the menu bar, open Fix transcript terms and choose the TXT file. Enter one rule per line, such as Meyer = Maya. Save corrected copy leaves the original unchanged.",
  ),
  "meetily-correct-transcript": msg(
    "With the meeting open, choose Correct transcript in the menu bar. Enter a name and its replacement, then use Replace or Replace all. Save local copy creates a separate file. Undo changes the working copy only.",
  ),
  "openwhispr-caption-check": msg(
    "Choose Transcript, then Share and export subtitles. Open the SRT file in Check captions from the menu bar. Review overlaps and fast or long captions before saving WebVTT. Times can be inaccurate, especially for imported audio. The tool preserves the supplied times.",
  ),
  "meetily-label-speakers": msg(
    "Choose Label speakers in the menu bar. Enter a speaker’s name, select their words in one paragraph and use Label selection. Save local copy keeps the original meeting unchanged.",
  ),
  "musescore-find-parallels": msg(
    "Analyze two selected monophonic parts at shared note attacks to spot parallel 5ths, parallel octaves and parallel unisons without writing colors or text into your score. Open Plugins > Find parallels to step through each suspect pair with Previous and Next using MuseScore's native note selection. Turn it off anytime to remove the QML plugin cleanly.",
  ),
  "audacity-detect-plosives": msg(
    "Select speech and choose Analyze > Nyquist > Agent Native > Detect plosives. Review the labels on likely pops without changing the audio. Undo removes the labels.",
  ),
  "audacity-tame-sibilance": msg(
    "Select speech and choose Effect > Nyquist > Agent Native > Tame sibilance. Set the frequency, threshold and reduction, then apply. Undo restores the audio.",
  ),
  "musescore-check-page-turns": msg(
    "Inspect laid-out page boundaries across your score or instrumental part and flag every page turn that lacks enough trailing and leading rest (or has a note tied across the break). Open Plugins > Check page turns, pick your minimum rest in beats, and jump straight to each tight page break with native selection without editing the score. Turn it off anytime to remove the QML plugin cleanly.",
  ),
  "blood-browser": msg(
    "Blood Browser Local is an independent window for testing the Blood Browser engine offline. Open the sample guide or turn a short article into Markdown and a PNG.",
  ),
  firefox: msg(
    "Firefox is a free, open-source web browser built around privacy and Reader View. Browse in a dedicated profile that stays completely separate from any Firefox bookmarks, tabs or settings you already have.",
  ),
  chartdb: msg(
    "ChartDB is an open-source database diagram editor for mapping tables, relationships and SQL schemas locally. Paste SQL or build tables visually, organize them by color and export SQL without an account.",
  ),
  mazanoke: msg(
    "MAZANOKE is an open-source image optimizer that shrinks and converts batches of photos directly on your Mac. Adjust quality, limit dimensions and convert JPG, PNG, WebP, HEIC or ICO files offline with nothing uploaded.",
  ),
  jan: msg(
    "Jan is an open-source desktop AI chat app for running local open-weight models offline or connecting cloud providers with your own API key. Organize documents into projects and keep chats in a dedicated profile separate from any existing Jan install.",
  ),
  emdash: msg(
    "Emdash is an open-source desktop workspace for running coding agents in parallel, giving each task its own isolated Git worktree, diff view and pull request flow. It runs the verified official Apple silicon release in a separate profile.",
  ),
  yogurt: msg(
    "Yogurt is a local-first meeting recorder and note taker that captures calls, transcribes audio and writes summaries on your Mac without an account or meeting bot. Import past Granola notes and keep every recording and model in a separate profile.",
  ),
  opensky: msg(
    "Opensky is an open-source desktop screen and voice assistant that can click, type and navigate apps on your Mac using a private local vision model, an API key or ChatGPT. Built-in commands work offline in an isolated profile.",
  ),
  invokeai: msg(
    "InvokeAI is an open-source image generation studio with a prompt workspace and a layered canvas for inpainting, outpainting and local refinements. Every saved image carries its generation settings, and all runtimes and models stay in an isolated profile.",
  ),
  cap: msg(
    "Cap is an open-source screen recorder and Studio editor for capturing walkthroughs, trimming clips, adding blur masks and exporting high-resolution video locally on your Mac. Recordings and settings stay in a separate profile.",
  ),
};
// Mac App Store style key features: a few scannable lines per app, shown under its overview.
const bullets: Readonly<Record<string, readonly string[]>> = {
  "forms-2": [
    msg("Custom forms for surveys, signups and intake requests"),
    msg("Flexible question types and clean, readable layouts"),
    msg("Instant shareable links for collecting submissions anywhere"),
    msg("Centralized response view for reviewing and comparing answers"),
  ],
  figcraft: [
    msg("Responsive frames with auto layout for mobile, tablet and desktop"),
    msg("Reusable components, shared styles and color variables across screens"),
    msg("Clickable prototypes with interactive transitions for testing user journeys"),
    msg("Developer Mode for inspecting sizes, spacing and component properties"),
    msg("Annotations and handoff notes kept alongside every screen design"),
  ],
  photocraft: [
    msg("Exposure, shadow recovery and selective color correction tools"),
    msg("Subject selection, layer masks and non-destructive image compositing"),
    msg("Brushwork, editable typography and vector shapes on separate layers"),
    msg("Layered PSD file support for opening, editing and saving"),
    msg("Editable text, masks and adjustments preserved for later revisions"),
  ],
  vectorcraft: [
    msg("Precision pen tool for drawing and refining Bezier curves"),
    msg("Boolean shape tools to cut, join and combine geometry"),
    msg("Editable gradients, blends and color meshes for rich depth"),
    msg("Custom lettering and typography paired with vector illustrations"),
    msg("Reusable symbols, organized layers and non-destructive clipping masks"),
  ],
  filmcraft: [
    msg("Multitrack timeline for cutting, trimming and sequencing video clips"),
    msg("Stacked video layers for B-roll, overlays and picture-in-picture edits"),
    msg("Color matching across shots with customizable titles and subtitles"),
    msg("Separate audio tracks for balancing dialogue, music and sound effects"),
    msg("Timeline volume automation and full-sequence playback preview"),
  ],
  lightcraft: [
    msg("Folder browsing, star ratings and curated collections for shoots"),
    msg("Non-destructive RAW development for exposure, white balance and contrast"),
    msg("Selective masks for brightening subjects and recovering sky detail"),
    msg("Batch editing to apply consistent corrections across entire sessions"),
    msg("Before-and-after version comparison with export for print and sharing"),
  ],
  effectcraft: [
    msg("Keyframe animation for position, scale, opacity and layer properties"),
    msg("Motion curves and property expressions for precise timing control"),
    msg("Layered compositing combining video footage, graphics, type and effects"),
    msg("Nested compositions for reusing animated titles across larger projects"),
    msg("3D layer space with virtual cameras, lights and render queue"),
  ],
  designcraft: [
    msg("Configurable margins, columns, guides and flowing multi-page text frames"),
    msg("Image and pull-quote frames with automatic surrounding text wrap"),
    msg("Paragraph and character styles with baseline alignment and hyphenation"),
    msg("Reusable master layouts, running headings and automatic page numbers"),
    msg("Full-publication layout review and preparation for print output"),
  ],
  soundcraft: [
    msg("Multitrack audio recording and clip editing on a timeline"),
    msg("MIDI piano roll for composing melodies, chords and timing"),
    msg("Software instruments layered alongside live vocals and recorded takes"),
    msg("Channel mixer with audio effects, shared buses and automation"),
    msg("Export options for stereo master mixes or individual stems"),
  ],
  cadcraft: [
    msg("Precision 2D drafting with drawing tools and command-line input"),
    msg("Geometry snapping to endpoints, intersections and arc centers"),
    msg("Toggleable layers and reusable blocks for doors and fixtures"),
    msg("Measured dimensions and material hatching for technical documentation"),
    msg("Print-ready sheet layouts and DXF export for CAD exchange"),
  ],
  texturecraft: [
    msg("Direct 3D surface painting with synchronized flat texture view"),
    msg("Non-destructive layer stack for markings, dirt and material finishes"),
    msg("Physically based controls for metallic, rough and glossy surfaces"),
    msg("Geometry-aware masks for edge wear and crevice dirt"),
    msg("Detail baking and texture map export for game engines"),
  ],
  materialcraft: [
    msg("Node-based graph connecting shapes, noise patterns and surface filters"),
    msg("Masking tools for blending materials and placing fine surface detail"),
    msg("Side-by-side 2D texture and 3D wrapped lighting previews"),
    msg("Seamless tiling inspection and adjustable controls for material variations"),
    msg("Export of color, roughness and detail maps for 3D engines"),
  ],
  solidcraft: [
    msg("Dimensioned 2D sketches with geometric constraints for edges and holes"),
    msg("Solid modeling through extrusions, revolutions, cuts and hollowing"),
    msg("Corner rounding and repeated feature patterns for mounting hardware"),
    msg("Parametric feature history for revising earlier steps at any time"),
    msg("Automatic model updates whenever sketch dimensions or constraints change"),
  ],
  anicraft: [
    msg("Vector drawing tools with editable points, curves and reusable symbols"),
    msg("Layered timeline supporting frame-by-frame and keyframe animation workflows"),
    msg("Onion skinning to align movement against neighboring frames"),
    msg("Automated position and shape tweening between key poses"),
    msg("Easing curves and motion path guides for natural timing"),
  ],
  fontcraft: [
    msg("Unified visual library indexing font folders, weights and styles"),
    msg("Custom text previews for testing headlines and body copy"),
    msg("Side-by-side typeface comparison at matched point sizes"),
    msg("Character map inspection for glyphs, language support and licenses"),
    msg("Project collections, tags and filters by designer or writing system"),
  ],
  loopcraft: [
    msg("Step-based channel rack for building looping drum patterns live"),
    msg("Layered percussion, bass and synthesizer instruments in one project"),
    msg("Piano roll for editing melodies, chords, timing and note velocity"),
    msg("Playlist arranger for assembling patterns into verses and choruses"),
    msg("Track level mixing and parameter automation across the arrangement"),
  ],
  stencilcraft: [
    msg("Vector shape drawing, path combining and custom lettering layouts"),
    msg("Mirrored artwork and repeated motifs for borders and patterns"),
    msg("Bridge placement to keep enclosed letter islands intact when cut"),
    msg("Full-scale cut inspection to spot fragile connections before fabrication"),
    msg("Kerf width compensation and tiling for oversized cutting projects"),
  ],
  openpencil: [
    msg("Native editing for .fig, .pen and .sketch design files"),
    msg("Frames, auto layout and CSS Grid for responsive interfaces"),
    msg("Reusable components, variants and themed design token variables"),
    msg("Selection inspection with Tailwind JSX and Storybook story export"),
    msg("Built-in linting for layer naming, layout and accessibility"),
  ],
  design: [
    msg("Infinite canvas for generating and comparing app screens side by side"),
    msg("Starting points from text prompts, visual references or existing HTML"),
    msg("Direct visual editing for text, colors, spacing and layout"),
    msg("Element-level feedback pins and saved design preferences for consistent revisions"),
    msg("Export to reviewable PDF snapshots, working HTML or project ZIPs"),
  ],
  comfyui: [
    msg("Visual node graph for wiring custom image processing pipelines"),
    msg("Built-in starter workflow ready to run without downloading models"),
    msg("Support for local text-to-image and photo editing model files"),
    msg("Private local storage for workflows, models and generated images"),
    msg("Reusable graphs for repeatable rendering and batch experimentation"),
  ],
  sculta: [
    msg("Scripted 3D modeling for holes, beveled edges and custom materials"),
    msg("Prompt-driven part design for enclosures, lamps and mechanical shapes"),
    msg("Shaded, wireframe and blueprint views with millimeter dimension checks"),
    msg("Watertight solid verification ready for physical fabrication"),
    msg("Export to .glb, .stl, .3mf and .step for web, printing and CAD"),
  ],
  pixelorama: [
    msg("Pixel brushes, custom color palettes and symmetrical mirror drawing"),
    msg("Dedicated tilemap layers for building game environments and levels"),
    msg("Layered frame-by-frame timeline with onion skinning and live playback"),
    msg("Sprite sheet generation from animated frame sequences"),
    msg("Direct export to still PNG images and animated GIF files"),
  ],
  svgedit: [
    msg("Lines, geometric shapes and freehand paths for vector illustration"),
    msg("Direct node and handle editing for refining curved paths"),
    msg("Canvas alignment tools for arranging text and graphic elements"),
    msg("Editable fills, strokes and colors without redrawing artwork"),
    msg("Import and export of standard SVG files for web and design"),
  ],
  jspaint: [
    msg("Classic pencil, brush, airbrush, fill bucket and geometric shape tools"),
    msg("Region selection for moving, copying, resizing and rotating artwork"),
    msg("Pixel-level zoom and eraser support for transparent backgrounds"),
    msg("Branching undo history for comparing alternate drawing directions"),
    msg("Familiar toolbox and color palette for mouse or touch"),
  ],
  squoosh: [
    msg("Live split-screen divider comparing original and compressed images side by side"),
    msg("Format conversion and quality controls with instant file-size readouts"),
    msg("Image resizing to exact output dimensions for web performance"),
    msg("Deep zoom inspection for checking edges, text and fine details"),
    msg("On-device local processing with no image uploads required"),
  ],
  hyperframes: [
    msg("Motion graphics and overlays styled with HTML, CSS and JavaScript"),
    msg("Multitrack timeline for sequencing video scenes, audio and captions"),
    msg("Real-time scrubbing and playback preview for checking edit pacing"),
    msg("Brand-consistent layouts matching your existing web product and styles"),
    msg("Direct editing of local Studio projects inside your workspace"),
  ],
  opencut: [
    msg("Timeline sequencing for arranging and trimming video and image clips"),
    msg("Playback speed adjustments for controlling shot pacing and rhythm"),
    msg("Layered titles and graphic overlays timed above video footage"),
    msg("Audio tracks for lining up background music and voice narration"),
    msg("Full-sequence playback preview and direct video file export"),
  ],
  drawio: [
    msg("Shape libraries for flowcharts and networks"),
    msg("Connectors that follow shapes as you move them"),
    msg("Multiple pages in one diagram"),
    msg("Import from Visio (.vsdx)"),
    msg("Export to PNG, SVG and PDF"),
  ],
  excalidraw: [
    msg("Infinite hand-drawn canvas for freehand sketches, shapes, text and images"),
    msg("Smart flowchart arrows that stay attached as boxes move"),
    msg("Frames for grouping sketches and walking through proposals step by step"),
    msg("Personal shape library for reusing common diagrams and components"),
    msg("Real-time shared boards with editable saves and PNG or SVG export"),
  ],
  pdfcraft: [
    msg("Full-text search and chapter bookmarks across long documents"),
    msg("Text highlights and contextual comments with threaded replies"),
    msg("File merging, page extraction and drag-to-reorder organization"),
    msg("Page rotation for sideways scans and document cleanup"),
    msg("Password protection for files before sharing"),
  ],
  wordcraft: [
    msg("Word document editing with familiar ribbon controls"),
    msg("Consistent heading, list and paragraph styles with tables"),
    msg("Automatic tables of contents, citations and footnotes"),
    msg("Tracked changes with accept and reject revision controls"),
    msg("Built-in spell check and mail merge for personalized letters"),
  ],
  deckcraft: [
    msg("PowerPoint file import and export for seamless sharing"),
    msg("Reusable themes, slide layouts and custom canvas sizes"),
    msg("Built-in charts, tables, shapes and image placement"),
    msg("Slide transitions and full-screen presentation mode"),
    msg("Consistent visual styling across multi-slide stories"),
  ],
  gridcraft: [
    msg("Formulas and cell references for live calculations"),
    msg("Fast sorting and filtering across large tables"),
    msg("Pivot tables for summarizing data by category or date"),
    msg("Conditional formatting rules to flag outlier values"),
    msg("Connected charts and in-cell trend lines for reporting"),
  ],
  notecraft: [
    msg("Freeform pages combining typed text, handwriting and sketches"),
    msg("Embedded images, PDFs and file attachments alongside notes"),
    msg("Sectioned notebooks organized by subject, client or project"),
    msg("Search across every page in your notebooks"),
  ],
  mailcraft: [
    msg("Classic folder list, message list and reading pane layout"),
    msg("Fast mailbox search by sender, date or attachment"),
    msg("Categories, flags and automated rules for inbox organization"),
    msg("Built-in calendar for checking schedules while replying"),
    msg("Integrated contacts and follow-up tasks alongside your mail"),
  ],
  openslide: [
    msg("React source editing for custom layouts and interactive charts"),
    msg("Direct canvas editing with drag, resize and alignment guides"),
    msg("Custom deck themes and step-by-step slide reveals"),
    msg("Full-screen presenter view with next slide, notes and timer"),
    msg("Optional slide comments for drafting rewrites in context"),
  ],
  univer: [
    msg("Formulas, cell formatting, sorting and column filters"),
    msg("In-sheet cell comments for notes and reviews"),
    msg("Automatic local saving on your Mac after each edit"),
    msg("Optional reversible mods for formula help and cell questions"),
  ],
  "super-productivity": [
    msg("Task organization by project, tag and deadline"),
    msg("Daily planning and timeboxing directly in the Planner"),
    msg("Built-in task timers comparing estimates against actual time"),
    msg("Pomodoro break intervals for sustained focus sessions"),
    msg("Local storage with no account or cloud required"),
  ],
  appflowy: [
    msg("Rich pages with headings, lists, tables and images"),
    msg("Structured databases with grid, Kanban board and calendar views"),
    msg("Sidebar workspace organization for documents and projects"),
    msg("Notion Markdown and CSV export import into local pages"),
    msg("Private on-device storage with no account or cloud server"),
  ],
  memos: [
    msg("Fast short-form notes for ideas, links and daily logs"),
    msg("Hashtag topic organization for quick filtering and recall"),
    msg("Image and file attachments stored alongside each note"),
    msg("Instant full-text search across your entire archive"),
    msg("Self-contained local database with no remote server required"),
  ],
  readest: [
    msg("EPUB and PDF library import directly from your device"),
    msg("Adjustable type size, line spacing and reading layouts"),
    msg("Scroll or page-turn modes with table of contents navigation"),
    msg("Passage highlights, attached notes and page bookmarks"),
    msg("Cross-book phrase search across your entire shelf"),
  ],
  stackedit: [
    msg("Side-by-side Markdown editor with synchronized live preview"),
    msg("Formatting toolbar alongside full plain-text Markdown support"),
    msg("Multi-document workspaces for organizing drafts and notes"),
    msg("Sync with Google Drive, Dropbox and GitHub repositories"),
    msg("Custom styling, HTML export and direct blog publishing"),
  ],
  immich: [
    msg("Upload photos and videos from your computer"),
    msg("Search for what is in a photo, such as a dog or a lighthouse"),
    msg("Group photos by face"),
    msg("See where your photos were taken on a map"),
    msg("Share albums with other accounts you create here"),
    msg("Keep your library when you remove and reinstall the app"),
  ],
  syncthing: [
    msg("Direct device-to-device folder synchronization with no cloud intermediary"),
    msg("End-to-end encrypted transfers across local and remote networks"),
    msg("Per-folder sharing controls and device write permissions"),
    msg("Private defaults with discovery, relays and reporting off"),
    msg("Isolated settings folder kept separate on your Mac"),
  ],
  "open-webui": [
    msg("Unified chat workspace for local and cloud AI models"),
    msg("Saved prompt library and personal notes alongside conversations"),
    msg("Zero-connection defaults with no data leaving your Mac"),
    msg("Private local database for all chat history and settings"),
  ],
  zen: [
    msg("Project workspaces in a clean vertical tab sidebar"),
    msg("Split View for browsing two pages side by side"),
    msg("Glance link previews without leaving your current page"),
    msg("Isolated browser profile with separate bookmarks and tabs"),
  ],
  brave: [
    msg("Default blocking for ads and cross-site web trackers"),
    msg("Per-site Shields controls right from the address bar"),
    msg("Built-in Leo sidebar for page summaries and translations"),
    msg("Isolated browser profile separate from your regular Brave setup"),
  ],
  "mail-2": [
    msg("Priority inbox triage that surfaces threads needing replies"),
    msg("Keyboard-driven navigation for moving rapidly through unread mail"),
    msg("Fast conversation search by sender or subject line"),
    msg("Threaded reading and drafting with full history in view"),
    msg("Follow-up reminders and a dedicated view for pending threads"),
  ],
  "calendar-2": [
    msg("Day, week and month views with instant event search"),
    msg("Two-way sync with your existing Google Calendar"),
    msg("Side-by-side calendar comparison for finding mutual meeting times"),
    msg("Single-event and recurring series editing for schedule changes"),
    msg("Shareable booking links with custom available hours"),
  ],
  "content-2": [
    msg("Block-based documents for briefs, guides and meeting notes"),
    msg("Inline page comments for focused team discussions"),
    msg("Nested pages and handbooks for shared team knowledge"),
    msg("Favorites, recents and fast workspace-wide search"),
    msg("Project collections tracking owners, status and due dates"),
  ],
  "slack-2": [
    msg("Priority inbox grouping unread channels, direct messages and threads"),
    msg("Full access to Slack channels and direct conversations"),
    msg("Side-by-side thread panel keeping the main channel visible"),
    msg("Emoji reactions for quick acknowledgments without clutter"),
    msg("Live sync for read status and replies with Slack"),
  ],
  clips: [
    msg("Screen recording with optional camera overlay and pause"),
    msg("Quick start and end trimming before sharing"),
    msg("Automatic summaries and chapters for scanning long videos"),
    msg("Searchable transcripts that jump straight to spoken moments"),
    msg("Permissioned share links with rich previews in Slack"),
  ],
  skyline: [
    msg("Full Telegram messaging built on open-source Telegram Web A"),
    msg("Private Claude composer panel for side-by-side drafting help"),
    msg("Strict isolation keeping chat history invisible to Claude"),
    msg("Manual control with nothing posted or saved as drafts"),
  ],
  mailspring: [
    msg("Multi-account IMAP email synced locally on your Mac"),
    msg("Threaded conversations for clear, focused reading"),
    msg("Keyboard shortcuts for fast inbox triage"),
    msg("Optional reversible command palette mod for mouse-free actions"),
  ],
  t3: [
    msg("Parallel agent threads organized by project"),
    msg("Isolated Git worktrees for independent tasks"),
    msg("Live command output and file change tracking"),
    msg("Side-by-side diffs beside each agent conversation"),
    msg("Built-in commits, branch pushing and pull requests"),
  ],
  zed: [
    msg("GPU-accelerated rendering in a native macOS window"),
    msg("Multi-buffer editing across files in one view"),
    msg("Integrated Git tools and built-in terminal"),
    msg("Isolated profile separate from your personal Zed config"),
    msg("Reversible starter mods and prompt-driven settings edits"),
  ],
  lapce: [
    msg("Native Rust editor with GPU-accelerated rendering"),
    msg("Built-in Vim keybindings and language server support"),
    msg("Integrated terminal, search and source control"),
    msg("Isolated profile separate from your personal Lapce config"),
    msg("Reversible starter mods for focus and quiet chrome"),
  ],
  rscode: [
    msg("Native Rust GPUI editor compatible with VS Code settings and shortcuts"),
    msg("Runs unmodified VS Code extensions from Open VSX"),
    msg("Isolated user data, extensions and shared storage folders"),
    msg("Edit settings and keybindings live with automatic rollback"),
    msg("One-click Pull Request Map and Peel the Stack review mods"),
  ],
  codeedit: [
    msg("Native Swift editor with project navigator, tabs and splits"),
    msg("Integrated terminal and source control panel"),
    msg("Isolated profile separate from your personal CodeEdit setup"),
    msg("Reversible starter mods for focus and quiet chrome"),
  ],
  compositor: [
    msg("Zoomable canvas for arranging and layering images"),
    msg("Native macOS app for Apple silicon on macOS 26 or later"),
    msg("Isolated profile separate from your personal Compositor setup"),
    msg("Reversible starter mods for appearance and navigation"),
  ],
  bruno: [
    msg("Local collections and environments"),
    msg("Postman and OpenAPI imports"),
    msg("HTTP and GraphQL requests"),
    msg("Optional comparisons from the Mac menu bar"),
  ],
  rustyfiles: [
    msg("Fast folder browsing with list and tile layouts"),
    msg("Native macOS app for Apple silicon on macOS 26 or later"),
    msg("Isolated profile separate from your personal RustyFiles setup"),
    msg("Reversible starter mods for contrast and media folders"),
  ],
  ghostty: [
    msg("GPU-accelerated terminal rendering in a native macOS window"),
    msg("Native tabs, splits and quick terminal support"),
    msg("Isolated configuration separate from your personal Ghostty setup"),
    msg("Ask for a shell command or help with a selected error"),
    msg("Prompt-driven config customization with one-click rollback"),
  ],
  "code-server": [
    msg("Syntax highlighting, multi-file search and integrated terminal"),
    msg("Built-in Git diffs and folder-scoped project access"),
    msg("Community extensions from the Open VSX registry"),
    msg("Isolated profile with telemetry and update checks disabled"),
    msg("Optional vertical tabs and inline agent prompts for selected code"),
  ],
  opencode: [
    msg("Live code reading, editing and command execution"),
    msg("Multiple persistent sessions per local project"),
    msg("Bring-your-own API keys for Claude, GPT and Gemini"),
    msg("Private local profile for credentials and session history"),
    msg("Optional diff review progress markers via reversible mods"),
  ],
  openclaw: [
    msg("Agent chat and live tool-run inspection"),
    msg("Local session management in the Control UI"),
    msg("Bring-your-own model provider configuration"),
    msg("Private profile folder separate from global settings"),
    msg("Local gateway with network discovery disabled"),
  ],
  orca: [
    msg("Parallel agent workspaces backed by isolated Git worktrees"),
    msg("Coordinator workflows to split large changes across workers"),
    msg("Local execution and remote machine connections"),
    msg("Switchable chat and live terminal output views"),
    msg("Per-branch file inspection, diffs and pull request tracking"),
  ],
  plannotator: [
    msg("Direct Markdown editing for local project plans"),
    msg("Inline comments anchored to specific passages"),
    msg("Requirement flags and change suggestions in context"),
    msg("Consolidated review notes ready to copy and share"),
  ],
  marimo: [
    msg("Reactive cells that update dependents automatically"),
    msg("Cell dependency tracking across the notebook"),
    msg("Interactive sliders, charts and filterable tables"),
    msg("WebAssembly-powered local Python execution with no setup"),
    msg("Standard Python file export runnable as a script"),
  ],
  drawdb: [
    msg("Visual table editor with custom columns and data types"),
    msg("Foreign-key and primary-key relationship mapping"),
    msg("SQL schema import for existing databases"),
    msg("Instant SQL generation for PostgreSQL and MySQL"),
    msg("Local diagram storage inside your desktop profile"),
  ],
  genoffice: [
    msg("Documents, spreadsheets and slides in one app"),
    msg("Opens and saves .docx, .xlsx and .pptx files"),
    msg("Data folder separate from any GenOffice you already have"),
    msg("The app's own updater is switched off"),
  ],
  dbeaver: [
    msg("Unified client for PostgreSQL, MySQL, SQLite and DuckDB"),
    msg("Table browsing, relationship exploration and SQL querying"),
    msg("Data transfer between connected database systems"),
    msg("Isolated workspace separate from existing DBeaver profiles"),
    msg("Optional assistant queries for selected SQL snippets"),
  ],
  posthog: [
    msg("Product analytics dashboards, funnels and session insights"),
    msg("Date-range and breakdown filtering across live charts"),
    msg("Built-in Tight and Compact dashboard layouts"),
    msg("Chart-level @Claude questions for quick metric analysis"),
  ],
  mermaid: [
    msg("Flowcharts, sequence diagrams and Gantt schedules from text"),
    msg("Side-by-side code editor and live diagram preview"),
    msg("Automatic layout and real-time syntax error feedback"),
    msg("Built-in starter examples for common diagram types"),
    msg("SVG export and shareable view-only or editable links"),
  ],
  graphviz: [
    msg("Automatic graph layout from concise DOT definitions"),
    msg("Side-by-side text editing and live diagram preview"),
    msg("Dependency maps, organizational charts and network graphs"),
    msg("Import definitions from shared links or GitHub gists"),
    msg("Distraction-free presentation mode with hidden editor controls"),
  ],
  markmap: [
    msg("Instant mind maps generated from Markdown headings and lists"),
    msg("Inline links, notes and code blocks inside branches"),
    msg("Collapsible nodes for overview and deep-dive exploration"),
    msg("Smooth pan and zoom for large outlines"),
    msg("Configurable initial depth and shareable interactive pages"),
  ],
  dbgate: [
    msg("PostgreSQL, MySQL, MariaDB, SQLite, SQL Server and MongoDB connections"),
    msg("Table browsing, filtering and row editing"),
    msg("SQL editor with autocomplete and query history"),
    msg("Data export to CSV and JSON"),
  ],
  jsoncrack: [
    msg("Interactive node graphs for JSON, YAML, CSV and XML"),
    msg("JSONPath querying to isolate nested fields quickly"),
    msg("Syntax validation and conversion between structured formats"),
    msg("TypeScript type and JSON Schema generation from samples"),
    msg("Image export for technical docs and design reviews"),
  ],
  worldmonitor: [
    msg("Interactive world map with regional zoom and focus"),
    msg("Toggleable layers for weather, trade routes and infrastructure"),
    msg("Multi-source news headlines linked to event locations"),
    msg("Customizable dashboard panels for regional comparison"),
  ],
  "merge-2": [
    msg("Cross-repository GitHub pull request queue sorted by priority"),
    msg("Repository grouping for focused project reviews"),
    msg("Inline file diffs linked directly to review comments"),
    msg("Build and test check statuses beside proposed changes"),
    msg("Thread tracking for unresolved feedback and merge readiness"),
  ],
  opendesign: [
    msg("View the prototype alongside its source code"),
    msg("Compare typography and layout choices"),
    msg("Reopen saved projects on the same Mac"),
    msg("Ask @Claude about a pinned element with the optional Design feedback mod"),
  ],
  presenton: [
    msg("Start from a presentation template"),
    msg("Review the outline before generating slides"),
    msg("Edit slide text and adjust layouts"),
    msg("Get feedback from @Claude on a single slide with the optional Deck feedback mod"),
  ],
  opendaw: [
    msg("Multitrack timeline arrangement, piano roll editing and clip automation"),
    msg("Built-in synthesizers, drum machines, samplers, reverb, EQ and mastering"),
    msg("48 kHz WebAssembly AudioWorklet engine in an isolated studio tab"),
    msg("Private local Desktop project storage with portable .odb bundle exports"),
    msg("Built locally from pinned AGPL-3.0-or-later source with zero telemetry"),
    msg("Optional Strip silence mod and direct agent edits"),
  ],
  affine: [
    msg("Write block-based docs with links, tags and folders"),
    msg("Turn any doc into an edgeless whiteboard"),
    msg("Organize rows in table and Kanban databases"),
    msg("Import Markdown, Notion and Obsidian files"),
  ],
  "actual-budget": [
    msg("Monthly envelopes with balances that carry forward"),
    msg("Split purchases across categories and track transfers between accounts"),
    msg("Compare spending over time in reports"),
    msg("Import budgets from YNAB and export local backups"),
  ],
  pireel: [
    msg("Multi-track timeline with trimming, layering and a live preview canvas"),
    msg("Editable captions you can restyle and time against your footage"),
    msg("Local MP4 export and a timeline export for Premiere and DaVinci Resolve"),
    msg("Runs in its own tab with private local project storage"),
    msg("Built locally from pinned AGPL-3.0-only source with zero telemetry"),
    msg("Optional Import captions and Find and replace mods"),
  ],
  "chrome-devtools": [
    msg("Live DOM, CSS, Console and Network inspection via Electron's built-in Chromium DevTools"),
    msg("Dock DevTools on the right or bottom in-tab, or open a dedicated isolated window"),
    msg("Strict loopback-only origin lock with ephemeral sessions cleared on disconnect"),
    msg("Zero remote debugging ports and zero access to personal browser profiles"),
    msg("Optional reversible mods for Responsive Viewport Bar and Quick Dev Server Presets"),
  ],
  storybook: [
    msg("Connect directly to your running local Storybook v5, v3 or iframe server"),
    msg("Isolated ephemeral browser session locked strictly to your localhost origin"),
    msg("Bundled TypeScript CSF3 starter story examples ready to copy into any project"),
    msg("Never scans ports, follows redirects or executes package.json scripts automatically"),
    msg("Optional reversible mods for Quick Story Jump and Responsive Viewport Bar"),
  ],
  hex: [
    msg("Dictate offline after downloading a speech model"),
    msg("Search History to find a previous dictation"),
    msg("Combine several recordings into one text file with Batch transcription"),
    msg("Add names and acronyms from a sample of text with Vocabulary from writing"),
  ],
  openwhispr: [
    msg("Dictate with a shortcut or transcribe a local audio file"),
    msg("Export a note’s transcript as text or subtitles"),
    msg("Fix repeated names in a separate transcript copy"),
    msg("Check reading speed and line length before saving WebVTT"),
  ],
  anarlog: [
    msg("Transcribe a recording with Apple Speech"),
    msg("Summarize meetings on your Mac with Apple Intelligence"),
    msg("Check names, dates and amounts against the transcript"),
    msg("Find notes in your memo that the summary may have missed"),
  ],
  meetily: [
    msg("Import an audio file without microphone access"),
    msg("Request a summary on your Mac and review the assignments"),
    msg("Correct one or all occurrences of a name in a transcript copy"),
    msg("Label a speaker’s words without changing the original transcript"),
  ],
  musescore: [
    msg("Engrave orchestral scores, lead sheets, chord symbols and guitar tablature"),
    msg("Edit with palettes for clefs, key signatures, dynamics and articulations"),
    msg("Audition parts with built-in playback, mixer controls and concert pitch"),
    msg("Import and export MusicXML, MIDI, PDF and standalone .mscz score files"),
    msg("Optional QML mods to step through parallel 5ths/octaves and tight page turns"),
  ],
  handy: [
    msg("Dictate into the text field you’re using with a keyboard shortcut"),
    msg("Transcribe recordings locally without sending audio to a server"),
    msg("Turn spoken line and paragraph commands into breaks with Spoken formatting"),
    msg(
      "Expand saved phrases with Voice snippets and undo edits without changing the original file",
    ),
  ],
  helio: [
    msg("Compose melodies and chords in a clean, distraction-free piano roll"),
    msg("Highlight in-scale notes live with customizable harmonic key signatures"),
    msg("Keep alternate takes and arrangement revisions with built-in versioning"),
    msg("Import and export standard MIDI files alongside lightweight .helio projects"),
    msg("Optional Custom scale mod adds an editable Studio Blues scale to the picker"),
    msg(
      "Optional Arpeggio patterns mod fills the Arpeggiate menu with five ready-to-play patterns",
    ),
  ],
  kdenlive: [
    msg("Edit video and audio on a multitrack timeline"),
    msg("Optional mods cut silent pauses or make a vertical copy"),
    msg("Keep your open timeline unchanged while the mods work on a copy"),
    msg("Open the new project with File > Open to review the changes"),
  ],
  shotcut: [
    msg("Cut, trim and layer video and audio on a timeline"),
    msg("Optional mods cut silent pauses or make a vertical copy"),
    msg("Keep your open timeline unchanged while the mods work on a copy"),
    msg("Open the new project with File > Open to review the changes"),
  ],
  audacity: [
    msg("Edit multitrack waveforms with non-destructive clip trimming and snapping"),
    msg("Import and export WAV, FLAC, MP3 and Ogg Vorbis audio locally"),
    msg("Apply built-in EQ, compression, noise reduction and pitch effects offline"),
    msg("Runs inside a macOS sandbox that keeps projects private and blocks network egress"),
    msg("Optional mods label voice pops and soften harsh S sounds"),
  ],
  mixxx: [
    msg("Beatmatch across dual decks with scrolling waveforms, BPM detection and sync"),
    msg("Set hot cues, beat loops, key lock and smooth three-band EQ transitions"),
    msg("Organize offline crates and playlists separate from your personal music library"),
    msg("Supports standard USB MIDI DJ controllers and built-in deck effects"),
    msg("Optional Classic meters and Larger controls mods for readable booth setups"),
  ],
  "blood-browser": [
    msg("Follow links and expand notes in the sample guide"),
    msg("Render trusted plain text in a fixed article layout"),
    msg("Copy Markdown or save the rendered page as a PNG"),
    msg("Switch between a tab strip and a sidebar with spaces"),
  ],
  firefox: [
    msg("Fast, independent browsing with Enhanced Tracking Protection"),
    msg("Built-in Reader View for distraction-free articles"),
    msg("Separate browser profile that never touches your personal Firefox"),
    msg("Runs the verified official Mozilla release on your Mac"),
  ],
  chartdb: [
    msg("Import existing schemas from SQL and edit tables visually"),
    msg("Map table relationships and group schemas by color"),
    msg("Export clean SQL, DBML, JSON, PNG or SVG locally"),
    msg("Saves diagrams in your private desktop folder with no account needed"),
  ],
  mazanoke: [
    msg("Shrink batches of JPG, PNG, WebP, HEIC and ICO images locally"),
    msg("Control output quality and maximum width or height"),
    msg("Compare file size savings and download images individually or together"),
    msg("Runs offline with no sign-up and no uploads"),
  ],
  jan: [
    msg("Run local open-weight models offline or connect your own cloud API keys"),
    msg("Browse Jan Hub with memory fit indicators for your Mac"),
    msg("Upload documents into Projects so every chat can reference the same files"),
    msg("Separate data folder that never touches an existing Jan install"),
  ],
  emdash: [
    msg("Give each coding task its own Git worktree, terminal and diff panel"),
    msg("Run installed coding agents side by side without editing the same files"),
    msg("Review branch changes and open pull requests from one workspace"),
    msg("Runs the verified official Apple silicon release in a separate profile"),
  ],
  yogurt: [
    msg("Record live calls or import audio files without a bot joining meetings"),
    msg("Transcribe speech and generate local summaries with no account needed"),
    msg("Bring over existing Granola history via CSV or direct import"),
    msg("Keeps recordings, database and downloaded models in a separate profile"),
  ],
  opensky: [
    msg("Drive Mac apps by voice or text with on-device speech recognition"),
    msg("Choose a local vision model, your own API key or ChatGPT"),
    msg("Run built-in desktop commands offline before connecting any model"),
    msg("Runs the verified official Apple silicon release in a separate profile"),
  ],
  invokeai: [
    msg("Generate images from a prompt workspace or node workflow locally"),
    msg("Paint masks to inpaint, outpaint and refine selected areas on layers"),
    msg("Recall prompts, seeds and model settings saved inside generated files"),
    msg("Keeps the Python runtime, models and outputs in a separate profile"),
  ],
  cap: [
    msg("Record screen, camera and microphone locally in Studio Mode"),
    msg("Trim clips, split scenes and add blur masks before exporting video"),
    msg("Export up to 4K locally or share links when signed in"),
    msg("Keeps recordings and settings in a separate profile on your Mac"),
  ],
  gimp: [
    msg("Edit photos with layers, masks, selections and color curves"),
    msg("Apply and adjust non-destructive filters inside XCF projects"),
    msg("Automate repetitive image edits with built-in plug-ins and scripts"),
    msg("Open and export PNG, JPEG, WebP, TIFF and layered PSD files"),
  ],
  inkscape: [
    msg("Draw scalable logos, icons and diagrams directly in standard SVG"),
    msg("Combine, cut and reshape paths with non-destructive live effects"),
    msg("Organize multiple artboards in one file and export individual pages"),
    msg("Trace flat artwork into editable vector shapes and export print PDFs"),
  ],
  "material-maker": [
    msg("Design procedural textures by connecting pattern and noise blocks"),
    msg("Inspect materials flat and wrapped on a 3D model as you edit"),
    msg("Start quickly from a built-in library of reusable patterns and materials"),
    msg("Export finished texture maps for Godot, Unity, Unreal and Blender"),
  ],
  frescobaldi: [
    msg("Write LilyPond scores with syntax highlighting and auto-completion"),
    msg("Jump between a note on the page and its line of text with Point and Click"),
    msg("Set up instruments, clefs and staves quickly with the Score Wizard"),
    msg("Manage full scores and linked player parts from plain-text files"),
  ],
  libreoffice: [
    msg("Full Calc spreadsheet formulas, pivot tables and charts alongside Writer documents"),
    msg("Opens and saves ODF files as well as XLSX, DOCX, PPTX and PDF exports"),
    msg("Runs completely offline with no subscription or cloud account required"),
    msg("Isolated user profile keeps your personal LibreOffice setup untouched"),
  ],
  freecad: [
    msg("Constrained 2D sketches that drive parametric 3D solids and assemblies"),
    msg("Built-in TechDraw engineering sheets and CAM toolpath generation"),
    msg("Imports and exports STEP, IGES, STL, OBJ and DXF fabrication files"),
    msg("Isolated configuration and data folders on Apple silicon Macs with macOS 15+"),
  ],
  thunderbird: [
    msg("Unified inbox for multiple IMAP, POP and Exchange mail accounts"),
    msg("Built-in calendar, tasks, address book and RSS feed reader in one window"),
    msg("Local full-text search, message filters and OpenPGP encryption support"),
    msg("Launches in a separate profile without opening or modifying existing mail"),
  ],
  zettlr: [
    msg("Clean Markdown editing for local folders of notes, drafts and manuscripts"),
    msg("Zettelkasten wiki links, tags and instant full-text search across workspaces"),
    msg("Built-in citation support for BibTeX, CSL JSON and Zotero libraries"),
    msg("Isolated data folder keeps your personal Zettlr settings separate"),
  ],
  mucommander: [
    msg("Side-by-side dual panes for copying, moving and comparing folders by keyboard"),
    msg("Browse inside ZIP, TAR, GZIP and 7Z archives as regular folders"),
    msg("Connect directly to FTP, SFTP, SMB, NFS, HTTP and S3 remote storage"),
    msg("Isolated preferences and cache folders separate from any existing install"),
  ],
};
// A caveat that must stay visible beside the listing, such as an unofficial build or a required account.
const notes: Readonly<Record<string, string>> = {
  openpencil: msg(
    "Unofficial local build from OpenPencil’s MIT-licensed source, not endorsed by OpenPencil’s authors. Optional @Claude canvas comments can be enabled as a reversible mod.",
  ),
  comfyui: msg(
    "Unofficial local edition running on Apple silicon (macOS 14+) on CPU. No models are downloaded automatically; add your own model files to the models folder.",
  ),
  sculta: msg(
    "Scripts run locally in this tab. Using the built-in AI chat requires a Sculta account sign-in.",
  ),
  pixelorama: msg(
    "Runs in a temporary browser session. Save a copy of your project before closing the tab.",
  ),
  hyperframes: msg(
    "Opens one local Studio project at a time. The embedded editor has no export command; use the full HyperFrames toolchain to render an MP4.",
  ),
  opendaw: msg(
    "Unofficial local build from openDAW's pinned AGPL-3.0-or-later source, not made or endorsed by openDAW's authors. First build requires Node.js 23+ with npm 11 and Rust nightly (rust-src and wasm32-unknown-unknown).",
  ),
  pireel: msg(
    "Unofficial local build from Pireel’s pinned AGPL-3.0-only source, not made or endorsed by Pireel’s authors. AI chat, transcription and generation are not included. Uploads are limited to 100 MiB each. Only a small set of Google Fonts loads offline, and sound effects, background removal and strong noise reduction are unavailable.",
  ),
  affine: msg(
    "Unofficial local build of AFFiNE’s web edition. AI, sync, sharing and sign-in are unavailable. Your docs stay on this computer if you remove the app.",
  ),
  "actual-budget": msg(
    "Unofficial local build of Actual Budget. Bank connections and server sync are unavailable. Export a backup before removing the app.",
  ),
  opencut: msg("This listing covers the OpenCut Classic editor."),
  openslide: msg(
    "Unofficial local build from Open Slide’s MIT-licensed source, not made or endorsed by Open Slide’s authors.",
  ),
  univer: msg(
    "Excel file import and export are not included. Local build of Univer’s open-source spreadsheet.",
  ),
  "super-productivity": msg(
    "Unofficial local build of the MIT-licensed app, not made or endorsed by Super Productivity’s authors.",
  ),
  appflowy: msg(
    "Builds locally using Xcode; the first build takes a while and needs several GB of free space. Notion sync is not included.",
  ),
  memos: msg(
    "Unofficial local edition running the published Memos release on your Mac. First sign-up creates a local-only owner account.",
  ),
  syncthing: msg(
    "Unofficial edition running the published Syncthing release on your Mac. Discovery and relays stay off until you enable them.",
  ),
  "open-webui": msg(
    "Unofficial edition running the published Open WebUI release. Document search is not included, and first sign-up creates a local-only owner account. Open WebUI’s code is public, but a group of more than 50 people in any 30-day period has to keep its name and logo unless it gets written permission or buys a license.",
  ),
  "mail-2": msg("Requires a connected Gmail account."),
  "calendar-2": msg("Connect Google Calendar to sync changes with your existing schedule."),
  "slack-2": msg("Requires a connected Slack workspace."),
  skyline: msg(
    "Requires a Telegram account. Unofficial GPL-3.0 client not made, endorsed or supported by Telegram; sponsored messages remain visible.",
  ),
  mailspring: msg(
    "Unofficial local build of the GPL-3.0 source, not made or endorsed by Mailspring’s authors.",
  ),
  t3: msg("This is an unofficial edition of the open-source app."),
  zed: msg(
    "Runs the verified official Apple silicon release with no modified binary. Not endorsed by Zed Industries.",
  ),
  ghostty: msg(
    "Runs the verified official macOS release with no modified binary. Not endorsed by the Ghostty project.",
  ),
  lapce: msg(
    "Runs the verified official Apple silicon release with no modified binary. Not endorsed by the Lapce project.",
  ),
  rscode: msg(
    "Runs the verified official Apple silicon macOS 13+ release with no modified binary. Not endorsed by the RSCode author.",
  ),
  codeedit: msg(
    "Runs the verified official release with no modified binary. Not endorsed by the CodeEdit project.",
  ),
  compositor: msg(
    "Runs the verified official release with no modified binary. Requires macOS 26 or later. Not endorsed by the Compositor author.",
  ),
  bruno: msg(
    "Requires an Apple silicon Mac. The official app may register itself to open bruno:// links.",
  ),
  rustyfiles: msg(
    "Runs the verified official beta release with no modified binary. Requires macOS 26 or later. Not endorsed by the RustyFiles author.",
  ),
  hex: msg(
    "Requires an Apple silicon Mac with macOS 15 or later. This independent integration uses the official Hex release under the MIT license.",
  ),
  openwhispr: msg(
    "Removing OpenWhispr keeps its notes, settings, downloaded models and exported files. Manage Microphone access in System Settings.",
  ),
  meetily: msg(
    "Requires an Apple silicon Mac. Get downloads the official Community app (48.1 MB) and five model files (3.41 GB) from Hugging Face. Close other copies of Meetily first. Transcript tools require Accessibility access.",
  ),
  musescore: msg(
    "Runs the verified official Apple silicon release (GPL-3.0) with no modified binary or MuseHub installer. Not endorsed by Muse Group.",
  ),
  helio: msg(
    "Runs the verified official Apple silicon release (GPL-3.0) with no modified binary or extra sound packs. Not endorsed by Helio.",
  ),
  kdenlive: msg(
    "Runs the verified official Apple silicon release (GPL-3.0) with no modified binary and no speech models. Not endorsed by KDE.",
  ),
  shotcut: msg(
    "Runs the verified official Apple silicon release (GPL-3.0) with no modified binary. Not endorsed by Meltytech.",
  ),
  gimp: msg(
    "Runs the verified official Apple silicon release (GPL-3.0-or-later) with no modified files. Not endorsed by the GIMP Team.",
  ),
  inkscape: msg(
    "Runs the verified official Apple silicon release (GPL-2.0-or-later) with no modified files. Not endorsed by the Inkscape Project.",
  ),
  "material-maker": msg(
    "Runs the verified official macOS release (MIT) with no modified files. Not endorsed by Rodz Labs.",
  ),
  frescobaldi: msg(
    "Runs the verified official Apple silicon release (GPL-2.0-or-later) with no modified files. Install LilyPond separately to engrave PDFs. Not endorsed by Frescobaldi.",
  ),
  audacity: msg(
    "Runs the verified official Apple silicon release (GPL-3.0) inside a macOS sandbox with external plug-ins and network access off. Not endorsed by Muse Group.",
  ),
  mixxx: msg(
    "Runs the verified official Apple silicon release (GPL-2.0-or-later) with no modified binary. Not endorsed by the Mixxx Development Team.",
  ),
  libreoffice: msg(
    "Runs the verified official Apple silicon release (MPL-2.0) with no modified binary. Not endorsed by The Document Foundation.",
  ),
  freecad: msg(
    "Requires an Apple silicon Mac with macOS 15 or later. Runs the verified official release (LGPL-2.1-or-later) with no modified binary. Not endorsed by The FreeCAD Project Association.",
  ),
  thunderbird: msg(
    "Runs the verified official macOS release (MPL-2.0) with no modified binary in a separate profile. Not endorsed by Mozilla or MZLA Technologies.",
  ),
  zettlr: msg(
    "Runs the verified official Apple silicon release (GPL-3.0-only) with no modified binary. Not endorsed by Hendrik Erz or the Zettlr project.",
  ),
  mucommander: msg(
    "Runs the verified official Apple silicon release (GPL-3.0-or-later) with no modified binary. Not endorsed by the muCommander project.",
  ),
  "code-server": msg(
    "Unofficial local edition powered by coder/code-server, not affiliated with Microsoft or Coder. Microsoft Marketplace and account sign-in are not included.",
  ),
  opencode: msg(
    "Unofficial local edition of OpenCode. Browser-based provider sign-in is not supported, so connect an API key instead.",
  ),
  openclaw: msg(
    "Unofficial local edition running the published OpenClaw release. Connect your own model provider when ready.",
  ),
  plannotator: msg("Works with one local plan at a time in this tab."),
  marimo: msg(
    "Runs WebAssembly-compatible packages in a temporary session. Download your notebook before closing the tab.",
  ),
  drawdb: msg("Supports local editing without account sign-in or cloud sharing."),
  genoffice: msg(
    "Unofficial build of the Apache-2.0 source, not made or endorsed by GenOffice's authors. Installing needs 9 GB free. Updating needs 7 GB, because the previous version is kept. AI inside GenOffice needs your own key or a Genspark sign-in.",
  ),
  dbeaver: msg(
    "Unofficial edition of DBeaver Community built on this Mac. Only SQL you explicitly select is sent to an assistant.",
  ),
  posthog: msg(
    "Requires a PostHog Cloud account and connects to your own project. Most of PostHog’s code is open source, while its enterprise features have a separate paid license.",
  ),
  worldmonitor: msg(
    "Opens the live public dashboard in a fresh session each time. Closing the tab clears your panel settings.",
  ),
  "merge-2": msg(
    "Connects to your GitHub account to sync pull requests, reviews and status checks.",
  ),
  "chrome-devtools": msg(
    "Reuses Chromium DevTools bundled with Electron in an ephemeral session. Connects only to explicit localhost HTTP URLs you enter and never opens a remote debugging port.",
  ),
  storybook: msg(
    "Connects only to a local Storybook server you start yourself. Never scans ports or runs project scripts automatically.",
  ),
  "blood-browser": msg("Requires an Apple silicon Mac with macOS 15 or later."),
  firefox: msg(
    "Runs the verified official Mozilla release (MPL-2.0) in a separate profile with no modified binary. Not endorsed by Mozilla.",
  ),
  chartdb: msg(
    "Runs locally in a private tab with no account sign-in, cloud prompts or analytics.",
  ),
  mazanoke: msg("Processes every image locally in your private tab with no network uploads."),
  jan: msg(
    "Runs the verified official release (Apache-2.0) in a separate data folder with no modified binary. Not endorsed by Jan.",
  ),
  emdash: msg(
    "Runs the verified official Apple silicon release (Apache-2.0) in a separate profile with no modified binary. Requires macOS 13 or later. Not endorsed by Emdash.",
  ),
  yogurt: msg(
    "Runs the verified official Apple silicon release (MIT) in a separate profile with no modified binary. Requires macOS 14.4 or later. First launch downloads local models. Not endorsed by Yogurt.",
  ),
  opensky: msg(
    "Runs the verified official Apple silicon release (MIT) in a separate profile with no modified binary. Requires macOS 13 or later. Not endorsed by Opensky.",
  ),
  invokeai: msg(
    "Runs the verified official Apple silicon launcher (Apache-2.0) in a separate profile with no modified binary. Requires macOS 11 or later. Not endorsed by InvokeAI.",
  ),
  cap: msg(
    "Runs the verified official Apple silicon release (AGPL-3.0) in a separate profile with no modified binary. Requires macOS 12.3 or later. Cap’s official desktop build requires a paid license for work or commercial use. Not endorsed by Cap.",
  ),
};
// One line for rows, featured cards and detail headers. `descriptions` keeps the longer text.
const summaries: Readonly<Record<string, string>> = {
  foyer: msg("See what needs your attention when you start a new chat."),
  "foyer-fleet": msg("Arrange chats on a canvas and open the one that needs you."),
  "foyer-activity": msg("Follow the files your agent reads and changes."),
  "j3-code": msg("See more chats and keep workspace details beside them."),
  "workspace-panel": msg("Check your branch and usage in one side panel."),
  "image-switcher": msg("Jump between images by filename."),
  captains: msg("Group chats into crews with pixel art captains."),
  "thread-compaction": msg("Choose how much history each thread keeps."),
  "simple-sidebar": msg("Keep pinned chats in place and spot replies at a glance."),
  "browser-element-picker": msg("Point to a page element to show your agent what to change."),
  "agent-inbox": msg("See chats waiting on you."),
  inbox: msg("Answer or review chats waiting on you beside Settings."),
  sidebar: msg("See chats waiting on you below Search."),
  rows: msg("Fit each thread on one line."),
  titles: msg("Tell matching threads apart by project."),
  stay: msg("Keep working threads in the main sidebar list."),
  corners: msg("Give buttons and inputs tighter corners."),
  scrollbar: msg("Make scrollbars ten pixels wide."),
  "opendesign-comments": msg("Mention @Claude in OpenDesign comments."),
  "presenton-comments": msg("Ask @Claude about a slide in Presenton."),
  "openpencil-agent-mentions": msg("Apply layout and copy fixes from design comments."),
};
export function summaryFor(id: string) {
  const value = summaries[id];
  return typeof value === "string" ? m(value) : undefined;
}
export function descriptionFor(id: string) {
  const value = Object.hasOwn(descriptions, id) ? descriptions[id] : undefined;
  return value !== undefined ? m(value) : undefined;
}
export function bulletsFor(id: string) {
  const values = Object.hasOwn(bullets, id) ? bullets[id] : undefined;
  return values?.map((value) => m(value));
}
export function noteFor(id: string) {
  const value = Object.hasOwn(notes, id) ? notes[id] : undefined;
  return value !== undefined ? m(value) : undefined;
}
