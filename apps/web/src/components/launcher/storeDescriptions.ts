import { m } from "~/i18n/messages";
import { msg } from "gt-react";

const descriptions: Readonly<Record<string, string>> = {
  figcraft: msg(
    "Lay out app screens with frames and auto layout, then reuse components and variants to keep repeated elements in sync. Link frames into clickable prototypes, swap styles and color variables for light and dark modes, and refine vector artwork on the same canvas.",
  ),
  photocraft: msg(
    "Open a layered PSD and select the part of the image you want to change. Paint on a mask to reveal detail, use Curves to adjust contrast, or edit a text layer without flattening the artwork beneath it.",
  ),
  vectorcraft: msg(
    "Draw illustrations with tools for paths, shapes and type, then combine artwork with Pathfinder operations and clipping masks. Refine nodes directly on the canvas, apply live effects such as glows, and organize finished pieces into reusable symbols.",
  ),
  filmcraft: msg(
    "Trim and arrange video clips on a multitrack timeline. Add titles and subtitles, match color across shots, and adjust the audio mix while you watch the cut.",
  ),
  lightcraft: msg(
    "Build a photo library around folders and ratings, then develop raw files with non-destructive exposure, color and detail controls. Compare edits against earlier states, apply adjustments across a batch of similar frames, and export finished images for sharing or print.",
  ),
  pdfcraft: msg(
    "Read long documents with threaded comments kept beside the pages they discuss. Combine files into one PDF, split out the pages you need, reorder and rotate sheets, and protect sensitive documents with passwords before you share them with other people.",
  ),
  effectcraft: msg(
    "Build motion graphics from compositions, layered elements and keyframed properties, then shape movement with curves and expressions. Add effects and layer styles, place cameras and lights for 3D scenes, and queue finished compositions for rendering.",
  ),
  designcraft: msg(
    "Lay out magazine pages, newsletters and reports with columns, frames and a paragraph composer that flows text across pages. Place pull quotes and folios, keep styles consistent through a long document, and prepare finished layouts for print.",
  ),
  wordcraft: msg(
    "Draft letters and reports in a ribbon interface with styles for headings, body text and lists. Insert tables and references, review suggested changes with track changes, merge a letter with a mailing list, and save work as a Word document.",
  ),
  soundcraft: msg(
    "Record takes onto separate tracks, then edit clips, MIDI notes and automation lanes in a multitrack timeline. Balance levels in the mixer with plugins and sends, group related tracks together, and bounce a finished mix for sharing.",
  ),
  deckcraft: msg(
    "Create slides from themes and layouts, adding shapes, pictures, tables and charts to each page. Animate transitions between slides, rehearse a full-screen presentation, and open or save PowerPoint files.",
  ),
  cadcraft: msg(
    "Draft floor plans and technical drawings with a command line, object snaps, layers and blocks you may already know from other CAD tools. Add dimensions and hatching, reuse repeated symbols, and exchange drawings through DXF files.",
  ),
  gridcraft: msg(
    "Enter data into cells, build totals with formulas, and format results with conditional rules and sparklines. Turn ranges into live charts for a dashboard, sort and filter large tables, and save spreadsheets in familiar file formats.",
  ),
  texturecraft: msg(
    "Paint color, roughness and other PBR maps directly onto a 3D model in layers, with masks controlling where each layer appears. Bake mesh maps from high-detail geometry, reuse smart materials across parts, and export textures for a game engine.",
  ),
  materialcraft: msg(
    "Wire primitives and mathematical functions together in a node graph to build procedural surface materials. Preview changes live in 2D and on a 3D model, tune noise and wear by hand, and export the maps your engine needs.",
  ),
  solidcraft: msg(
    "Sketch a profile, constrain it with dimensions, and extrude or revolve it into a solid part. Edit the parametric feature timeline whenever a measurement changes and watch the model rebuild, then add fillets, shells and patterned holes.",
  ),
  notecraft: msg(
    "Keep notebooks, sections and pages as ordinary folders and files on your own device. Write and sketch on pages with pictures and attachments nearby, reorganize sections as a project grows, and choose how those files sync.",
  ),
  mailcraft: msg(
    "Browse folders and read conversations in a side-by-side layout. Flag a message to follow up, organize the inbox with categories and rules, and switch to your calendar, contacts or tasks from the same window.",
  ),
  artcraft: msg(
    "Block out a shot by placing characters and cameras in a 3D scene. Experiment with lighting and framing, then choose a model to turn the composition into an image or video.",
  ),
  "craft-launcher": msg(
    "Browse the Craft suite in a grid or list. See which versions are available, check each editor’s status and manage builds from the publisher’s desktop launcher.",
  ),
  anicraft: msg(
    "Animate vector characters on a stage with onion skinning showing poses before and after the current frame. Tween movement and shape changes along a layered timeline, ease the motion with editable curves, and reuse symbols across scenes.",
  ),
  fontcraft: msg(
    "Point the library at folders you already keep fonts in and browse them by family, with glyph previews for closer inspection. Compare similar typefaces side by side, organize collections for a project, and add families from shared collections.",
  ),
  loopcraft: msg(
    "Build a song pattern by pattern in a piano roll, setting note velocity as you draw each line. Arrange finished patterns into sections in the lane below, layer synthesized parts together, and mix the result into a complete track.",
  ),
  stencilcraft: msg(
    "Design stencils from shapes, stars and compound paths, then plan bridges and islands before anything gets cut. Preview how separate pieces hold together at cutting size, clean up the artwork, and prepare files for laser, vinyl or blade cutters.",
  ),
  markmap: msg(
    "Write an outline in Markdown and watch headings become branches you can fold, zoom and pan. Keep paragraphs and code attached to their branch as notes, use task lists and links inside the map, and share the result as a page.",
  ),
  opencut: msg(
    "Trim clips and place video, audio and titles along a timeline with direct handles for the basics. Stack layers for captions and overlays, adjust playback speed, and export a finished edit.",
  ),
  mermaid: msg(
    "Write diagram text for flowcharts, sequence charts and Gantt timelines and see the drawing update as you type. Fix syntax errors from immediate feedback, save a finished chart as SVG, and share links that open a view or editable copy.",
  ),
  squoosh: msg(
    "Drop in a photo and compare compressed versions side by side before you download the smaller file. Try different formats and quality settings, watch the file size change live, and inspect details at full resolution to judge artifacts.",
  ),
  jsoncrack: msg(
    "Paste JSON, YAML, CSV or XML and explore the structure as an interactive graph beside the text. Expand branches to trace nested values, convert data between formats, validate formatting, and generate typed models for your code.",
  ),
  stackedit: msg(
    "Write Markdown in a focused editor with a live rendered preview beside your text. Sync documents with cloud storage, apply themes and custom styling, publish pages through connected services, and keep longer writing in one workspace.",
  ),
  svgedit: msg(
    "Open an SVG file and edit its paths, shapes and text on a canvas with familiar drawing tools. Change colors and alignment, import artwork to trace or adjust, and save the result back as scalable vector markup.",
  ),
  jspaint: msg(
    "Paint with the classic toolbox of pencils, brushes, airbrush, polygon selection and fill tools on a pixel canvas. Rotate and resize the image, work with text labels and colors, and save drawings in the bitmap formats.",
  ),
  graphviz: msg(
    "Write a graph definition in DOT and render nodes and edges in the preview pane. Load a definition from a shared link or gist, toggle back to the editor when revising, and share a presentation link with the graph prefilled.",
  ),
  excalidraw: msg(
    "Start with a few boxes and arrows, then invite someone to sketch with you on the same whiteboard. Group ideas into frames, save a reusable diagram to your library, or export the finished board as an SVG or PNG.",
  ),
  t3: msg(
    "Give each coding task its own thread. Follow the agent’s progress, inspect the files it changed and review a diff alongside the conversation. Switch projects from the sidebar when another thread needs your input.",
  ),
  blender: msg(
    "Shape a 3D scene with modeling and sculpting tools. Rig a character, animate it on the timeline and position the camera. Adjust lighting, render a sequence or put the shots together in the video editor.",
  ),
  hyperframes: msg(
    "Arrange footage, HTML animations, captions and audio on the same timeline in Studio. Scrub to a frame, adjust the timing of a title and preview the cut before rendering the composition to MP4.",
  ),
  orca: msg(
    "Give an agent its own Git worktree so it can make changes while you keep working on another branch. Open the diff, run a command in the terminal or return to the conversation, all within the same workspace.",
  ),
  "mail-2": msg(
    "Use keyboard shortcuts to move from one conversation to the next. Search for an older message, reply in the thread and set a reminder to follow up if you don’t hear back.",
  ),
  "calendar-2": msg(
    "See your day, week or month at a glance. Search for a meeting, open it to check the guest list and adjust its time or details. Connect Google Calendar to keep your schedule in sync.",
  ),
  "content-2": msg(
    "Write private pages from rich text blocks, organized with nested navigation, favorites and recent visits in the sidebar. Build lightweight collections with rows, status and due dates, comment on pages, share them with teammates, and search everything.",
  ),
  "slack-2": msg(
    "Read channels, threads and direct messages mirrored from Slack, with reactions and read markers kept in sync. Triage an Important and Other priority inbox, jump into a thread without losing your place, and catch up from one workspace.",
  ),
  "merge-2": msg(
    "Find a pull request by repository, read the conversation and inspect the changed files. Jump between discussions and the relevant lines of code, then check the latest build results before merging.",
  ),
  clips: msg(
    "Record a walkthrough with your screen and camera. Use the transcript to find a moment, jump to it in the recording and share the clip with a teammate.",
  ),
  design: msg(
    "Describe a screen and receive a complete working HTML prototype you can refine with prompts and visual tweak controls. Compare several directions, keep your design system preferences for consistency, add element-anchored review comments, and export HTML or PDF.",
  ),
  "local-assistant-mentions": msg(
    "Type @ in a Docs comment or Team Chat thread and choose a desktop assistant. Posting the mention opens a discussion with that assistant and prepares a reply for you to review.",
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
  inbox: msg(
    "Open the inbox beside Settings in the T3 sidebar. Choose Answer to jump to a question in its original chat. After you reply, the approval stays in your inbox until you handle it.",
  ),
  sidebar: msg(
    "Look below Search in the T3 sidebar for chats waiting on you. Choose a row to jump to the question or approval in its original thread.",
  ),
  rows: msg(
    "Fit the thread title and time on one line in the T3 sidebar. Pins, status and approvals stay visible. Project and computer names are hidden.",
  ),
  titles: msg(
    "When threads in different projects share a title, T3 shows the project name beside each matching title in card view. Unique titles stay as they are.",
  ),
  stay: msg(
    "Keep threads in the main sidebar list while agents work or wait for approval. Check the status on each row without following it into a separate Working section.",
  ),
  corners: msg(
    "Give buttons and inputs tighter corners across T3. The shared corner radius changes from 0.5 rem to 0.25 rem, including controls in the sidebar and toolbar.",
  ),
  scrollbar: msg(
    "Make the scrollbars in T3 ten pixels wide. The wider handle gives you more room to grab it with a pointer in long threads and lists.",
  ),
};
export function descriptionFor(id: string) {
  const value = descriptions[id];
  return typeof value === "string" ? m(value) : undefined;
}
