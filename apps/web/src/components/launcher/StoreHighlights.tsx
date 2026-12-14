import { msg, useMessages } from "gt-react";
const highlights: Readonly<Record<string, readonly string[]>> = {
  figcraft: [
    msg("Give one button separate hover, pressed and disabled states."),
    msg("Bind colors and spacing to variables across screens."),
    msg("Combine overlapping shapes and keep the original paths editable."),
  ],
  photocraft: [
    msg("Brighten a background with a masked adjustment layer."),
    msg("Vary brush size and scattering as you paint."),
    msg("Keep type and vector shapes editable alongside photo layers."),
  ],
  vectorcraft: [
    msg("Adjust a blend by moving its spine path."),
    msg("Build smooth shading with a gradient mesh."),
    msg("Repeat a motif around a circle and refine the original."),
  ],
  filmcraft: [
    msg("Ripple a trim to close a gap between shots."),
    msg("Match color across clips in the same scene."),
    msg("Mix dialogue and music while watching the preview."),
  ],
  lightcraft: [
    msg("Rate a shoot and gather your picks into collections."),
    msg("Lift shadows inside a radial mask."),
    msg("Apply the same correction across a batch of similar photos."),
  ],
  pdfcraft: [
    msg("Jump between comments and bookmarks in a long document."),
    msg("Search the whole packet for a name or phrase."),
    msg("Reorder pages without rebuilding the file by hand."),
  ],
  effectcraft: [
    msg("Animate position and opacity with keyframes."),
    msg("Use expressions to control a camera move."),
    msg("Remap time to slow down part of a shot."),
  ],
  designcraft: [
    msg("Repeat page numbers and running heads with parent pages."),
    msg("Wrap paragraphs around a pull quote."),
    msg("Align columns of type to a baseline grid."),
  ],
  wordcraft: [
    msg("Build a table of contents from heading styles."),
    msg("Add citations and footnotes as you write."),
    msg("Review edits with tracked changes before sharing the document."),
  ],
  soundcraft: [
    msg("Adjust individual notes in the piano roll."),
    msg("Draw volume changes in an automation lane."),
    msg("Route tracks through a shared effect in the mixer."),
  ],
  deckcraft: [
    msg("Start a presentation with a theme and slide layouts."),
    msg("Combine charts, tables and images on a slide."),
    msg("Preview transitions before presenting full screen."),
  ],
  cadcraft: [
    msg("Snap lines to existing geometry for accurate joins."),
    msg("Reuse blocks for repeated elements in a floor plan."),
    msg("Mark dimensions on a layer you can hide later."),
  ],
  gridcraft: [
    msg("Highlight outliers with conditional formatting."),
    msg("Fit a trend line inside a cell with sparklines."),
    msg("Turn a range of values into a live chart."),
  ],
  texturecraft: [
    msg("Paint directly on the model as you rotate it."),
    msg("Separate color and surface roughness into layers."),
    msg("Use a mask to confine wear to exposed edges."),
  ],
  materialcraft: [
    msg("Combine noise and masks in a node graph."),
    msg("Inspect roughness and normal maps separately."),
    msg("Check repeating patterns on a textured model."),
  ],
  solidcraft: [
    msg("Turn a dimensioned sketch into a solid part."),
    msg("Round edges with fillets and repeat mounting holes."),
    msg("Change a measurement and rebuild the features that depend on it."),
  ],
  notecraft: [
    msg("Mix handwriting, typed notes and images on a page."),
    msg("Attach a PDF beside your meeting notes."),
    msg("Organize sections as folders for backup and sync."),
  ],
  mailcraft: [
    msg("Search across mailboxes for a flagged conversation."),
    msg("Apply rules based on the sender or subject."),
    msg("Keep the reading pane open while browsing messages."),
  ],
  artcraft: [
    msg("Choose a camera angle before generating a frame."),
    msg("Remove a background to reuse a subject."),
    msg("Mask a small area to guide the next edit."),
  ],
  "craft-launcher": [
    msg("Compare editor versions in the list view."),
    msg("Check which builds match your operating system."),
    msg("Preview typefaces from Google Fonts and Noto collections."),
  ],
  anicraft: [
    msg("Adjust individual anchor points with Subselection."),
    msg("Use onion skinning to compare neighboring frames."),
    msg("Keep masks and motion guides on separate layers."),
  ],
  fontcraft: [
    msg("Preview the same phrase in several typefaces."),
    msg("Check script coverage and designer credits."),
    msg("Tag families by project, weight or visual style."),
  ],
  loopcraft: [
    msg("Set note velocity in the piano roll."),
    msg("Automate a filter change across several bars."),
    msg("Launch clips in time with the beat."),
  ],
  stencilcraft: [
    msg("Add bridges to keep enclosed shapes in place."),
    msg("Mirror a motif or repeat it around a circle."),
    msg("Check the stencil at cutting size before exporting."),
  ],
  markmap: [
    msg("Fold a branch to focus on one topic."),
    msg("Keep links and task lists beside the relevant idea."),
    msg("Set the initial fold level in Markdown front matter."),
  ],
  opencut: [
    msg("Trim the start and end of a clip."),
    msg("Layer a title over video and add a soundtrack."),
    msg("Preview the sequence before exporting your edit."),
  ],
  mermaid: [
    msg("Start from a sequence diagram or Gantt chart example."),
    msg("Check the preview as you change labels and connections."),
    msg("Share a view-only diagram or an editable copy."),
  ],
  squoosh: [
    msg("Drag the divider across the image to compare detail."),
    msg("Zoom to actual pixels to spot compression artifacts."),
    msg("Compare file sizes before choosing a format."),
  ],
  jsoncrack: [
    msg("Filter nested data with JSONPath."),
    msg("Generate TypeScript types or a JSON Schema."),
    msg("Export the graph as PNG, JPEG or SVG."),
  ],
  stackedit: [
    msg("Scroll the preview and Markdown together."),
    msg("Sync files with Google Drive, Dropbox or GitHub."),
    msg("Publish a finished document as Markdown or HTML."),
  ],
  svgedit: [
    msg("Adjust a curve by moving its control points."),
    msg("Align shapes and edit text directly on the canvas."),
    msg("Save the drawing as an editable SVG."),
  ],
  jspaint: [
    msg("Revisit an earlier edit without losing other undo branches."),
    msg("Erase sections of an image to reveal transparency."),
    msg("Pinch to zoom and pan with two fingers on touchscreens."),
  ],
  graphviz: [
    msg("Specify connections between nodes in DOT."),
    msg("See the rendered graph beside its definition."),
    msg("Hide the editor and options when presenting."),
  ],
  excalidraw: [
    msg("Move a shape and its attached arrows follow."),
    msg("Paste a Mermaid diagram to turn it into editable shapes."),
    msg("Save a selection to your library for the next board."),
  ],
  t3: [
    msg("Give a thread its own Git worktree to isolate changes."),
    msg("Switch models as the task moves from planning to implementation."),
    msg("Review a proposed command before it runs."),
  ],
  blender: [
    msg("Pose a character with a rig and keyframes."),
    msg("Simulate cloth and rigid bodies in the scene."),
    msg("Combine render layers in the node compositor."),
  ],
  hyperframes: [
    msg("Scrub the timeline to check a transition frame by frame."),
    msg("Line up a caption with the moment it should appear."),
    msg("Preview the project after changing a title or animation."),
  ],
  orca: [
    msg("Switch between a chat and its terminal."),
    msg("Keep separate branches open in neighboring workspaces."),
    msg("Review the files changed by each agent before merging."),
  ],
  "mail-2": [
    msg("Find a thread by sender or subject."),
    msg("Move between messages with keyboard shortcuts."),
    msg("Flag a conversation that needs another look."),
  ],
  "calendar-2": [
    msg("Compare schedules before choosing a meeting time."),
    msg("Adjust a recurring event or invite another guest."),
    msg("Share a booking link for your available hours."),
  ],
  "content-2": [
    msg("Keep private and shared pages in separate sidebar sections."),
    msg("Group related notes under a parent page."),
    msg("Track status and due dates in a collection."),
  ],
  "slack-2": [
    msg("Catch up on unread activity by priority."),
    msg("Open replies alongside the channel conversation."),
    msg("React to a message without starting a new thread."),
  ],
  "merge-2": [
    msg("Group pull requests by repository or priority."),
    msg("Read feedback beside the lines it refers to."),
    msg("Review check results before deciding what to merge."),
  ],
  clips: [
    msg("Pause a recording and trim the parts you don’t need."),
    msg("Find a phrase in the transcript."),
    msg("Set sharing permissions for an individual clip."),
  ],
  design: [
    msg("Start from an HTML file or a visual reference."),
    msg("Adjust colors and spacing with visual controls."),
    msg("Export the finished prototype as a ZIP file."),
  ],
  inbox: [
    msg("The badge counts questions and approvals across all your projects."),
    msg("Dismiss hides a request. The chat keeps waiting for your answer."),
  ],
  sidebar: [
    msg("Approval and Question labels tell you what each thread needs."),
    msg("Dismiss a row to hide it, or choose Show to bring it back."),
  ],
  "mail-priority-inbox": [
    msg("Threads in the same priority group stay together as you scan the list."),
    msg("Changing the sort order leaves the messages in your inbox."),
  ],
  "mail-split-pane": [
    msg("Keep your place in the list while you read a longer thread."),
    msg("The reading pane adjusts to the space available in the window."),
  ],
  "mail-compose-dock": [
    msg("Check the list behind your draft without closing the composer."),
    msg("You choose when to send the message."),
  ],
  "slack-priority-feed": [
    msg("Check the unread count beside each priority group."),
    msg("Switch between conversations from the feed as you catch up."),
  ],
  "local-assistant-mentions": [
    msg("The posted mention gives the assistant the surrounding discussion for context."),
    msg("Review the suggested response before sharing it with the thread."),
  ],
  "calendar-focus-blocks": [
    msg("Suggestions use your availability to find an uninterrupted stretch of time."),
    msg("Adjust the time or close the editor to skip the suggestion."),
  ],
  "calendar-meeting-briefs": [
    msg("Start with a specific meeting so the brief stays relevant."),
    msg("The brief is private to you, even when other people are invited."),
  ],
  "meetings-to-tasks": [
    msg("Start from a saved note so the proposals reflect what you recorded."),
    msg("Review each follow-up before adding it to Tasks."),
  ],
  "tasks-meeting-follow-ups": [
    msg("Check the wording of a suggested task before accepting it."),
    msg("Reject an edit to leave the existing task unchanged."),
  ],
  rows: [
    msg("Scan more threads at once while keeping your folder order."),
    msg("Use the comparison below to check which details fit."),
  ],
  stay: [
    msg("Follow progress through the status on each thread."),
    msg("Pinned threads and project folders keep their usual order."),
  ],
  titles: [
    msg("Project names appear when identical titles would otherwise look the same."),
    msg("Existing thread titles are preserved."),
  ],
  corners: [
    msg("Compare the shape of buttons and inputs in the preview."),
    msg("The change applies wherever T3 uses its shared control radius."),
  ],
  scrollbar: [
    msg("Try dragging the handle in a long conversation."),
    msg("The width applies across views that use T3’s shared scrollbar style."),
  ],
};
export function StoreHighlights({ id }: { id: string }) {
  const m = useMessages();
  const items = highlights[id];
  if (!Array.isArray(items)) return null;
  return (
    <ul className="mt-3 list-disc space-y-1 pl-5 text-sm leading-relaxed text-foreground/85 marker:text-muted-foreground">
      {items.map((item) => (
        <li key={item}>{m(item)}</li>
      ))}
    </ul>
  );
}
