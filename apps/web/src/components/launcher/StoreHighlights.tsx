import { T3_APP_NAME } from "@agent-native/shell/appNames";
import { msg, useMessages } from "gt-react";
import {
  CalendarPlusIcon,
  CheckIcon,
  FileTextIcon,
  ListChecksIcon,
  MailCheckIcon,
  MessageSquareTextIcon,
  PresentationIcon,
  BotIcon,
  type LucideIcon,
} from "lucide-react";

type FeatureGroup = readonly [heading: string, first: string, second: string];
type Workflow = { readonly icon: LucideIcon; readonly ask: string; readonly done: string };
const appFeatures: Readonly<Record<string, readonly [FeatureGroup, FeatureGroup, FeatureGroup]>> = {
  "super-productivity": [
    [
      msg("Daily planning"),
      msg("Organize tasks by project, tag or deadline and plan Today locally."),
      msg("Add reviewed mods like Daily Focus 3, All Tasks and Overdue Fresh Start."),
    ],
    [
      msg("Time tracking"),
      msg("Start a timer on a task and compare estimates against actual time spent."),
      msg("Use Pomodoro breaks and timeboxing in the Planner without leaving the app."),
    ],
    [
      msg("Local and open source"),
      msg("Agent-Native builds the pinned MIT-licensed source locally with no account required."),
      msg("It is an unofficial build that Super Productivity's authors do not make or endorse."),
    ],
  ],
  openpencil: [
    [
      msg("Interface and vector design"),
      msg(
        "Open, edit and save .fig, .pen and .sketch files with frames, layers, auto layout and CSS Grid.",
      ),
      msg(
        "Build reusable components, variants and design token variables with live light and dark themes.",
      ),
    ],
    [
      msg("Specs, code and AI"),
      msg(
        "Inspect selections, export Tailwind JSX or Storybook stories, and lint naming, layout and accessibility.",
      ),
      msg("Pin questions to the canvas and revisit replies next to the design."),
    ],
    [
      msg("Local and open source"),
      msg(
        "Agent-Native builds the pinned MIT-licensed OpenPencil source on this Mac with no account required.",
      ),
      msg(
        "Turn on @Claude in comments as an optional reversible mod. This is an unofficial build not endorsed by OpenPencil's authors.",
      ),
    ],
  ],
  opendesign: [
    [
      msg("Prototypes, slides and docs"),
      msg("Explore a local project and inspect individual elements in its live preview."),
      msg("Switch between the rendered design and its code as you refine the layout."),
    ],
    [
      msg("Feedback on the canvas"),
      msg("Pin a comment to the exact title, image or button you want to discuss."),
      msg(
        "Choose Ask @Claude to review the text before sending it. Replies appear beneath the original note.",
      ),
    ],
    [
      msg("Local and open source"),
      msg(
        "Agent-Native builds the pinned Apache-2.0 OpenDesign source on this Mac in an isolated workspace.",
      ),
      msg(
        "Turn on @Claude in comments as an optional reversible mod. This is an unofficial build not endorsed by OpenDesign's authors.",
      ),
    ],
  ],
  openslide: [
    [
      msg("Slides built for coding agents"),
      msg(
        "Edit the React source for each slide, from the first headline to a custom interactive chart.",
      ),
      msg("Pin a comment to a slide and tag @Claude to ask for a rewrite."),
    ],
    [
      msg("Visual editing and presenting"),
      msg(
        "Drag, resize and edit text directly on the canvas with alignment guides, themes and step-by-step reveals.",
      ),
      msg(
        "Run fullscreen Present mode with a presenter view showing the next slide, speaker notes and a live timer.",
      ),
    ],
    [
      msg("Local source and mods"),
      msg("Make a custom theme for the whole deck or change a single slide."),
      msg(
        "Agent-Native builds the pinned MIT-licensed Open Slide source locally. This is an unofficial build not endorsed by Open Slide's authors.",
      ),
    ],
  ],
  presenton: [
    [
      msg("Start with a template"),
      msg("Use a consistent visual style across the deck and adjust the content of each slide."),
      msg(
        "Pick from built-in presentation templates or customize your own design system and layouts.",
      ),
    ],
    [
      msg("Edit slide by slide"),
      msg(
        "Refine slide text, layouts and visuals directly in the browser editor or with the AI assistant.",
      ),
      msg("Check a headline or simplify a busy slide before you present."),
    ],
    [
      msg("Your models, local and open source"),
      msg(
        "Choose a model for generation. The optional Deck feedback mod lets you ask @Claude about one slide.",
      ),
      msg(
        "Agent-Native builds the pinned Apache-2.0 Presenton source on this Mac. This is an unofficial build not endorsed by Presenton's authors.",
      ),
    ],
  ],
  pixelorama: [
    [
      msg("Pixel tools"),
      msg("Paint with a palette and mirror strokes for symmetrical shapes."),
      msg("Arrange tiles on a tilemap layer."),
    ],
    [
      msg("Animation"),
      msg("Use onion skins to line up each frame with the previous one."),
      msg("Preview the animation on the timeline."),
    ],
    [
      msg("Export"),
      msg("Turn a sequence of frames into a sprite sheet."),
      msg("Export a still image as PNG or an animation as GIF."),
    ],
  ],
  sculta: [
    [
      msg("Model"),
      msg("Describe a part, enclosure or lamp and refine its dimensions and colors."),
      msg("Write a short script to cut holes, bevel edges and add materials."),
    ],
    [
      msg("Inspect"),
      msg("Orbit the shaded model or switch to wireframe and blueprint views."),
      msg("Check that the solid is watertight and see its size in millimeters."),
    ],
    [
      msg("Export"),
      msg("Download .glb for web and games, or .stl and .3mf for 3D printing."),
      msg("Export .step to continue in CAD software."),
    ],
  ],
  readest: [
    [
      msg("Library"),
      msg("Import EPUB and PDF files from your device."),
      msg("Search for a phrase across the books on a shelf."),
    ],
    [
      msg("Reading view"),
      msg("Adjust type size and spacing in reflowable books."),
      msg("Switch between scrolling and turning pages."),
    ],
    [
      msg("Annotations"),
      msg("Highlight a passage and attach a note to it."),
      msg("Bookmark a page to find it again."),
    ],
  ],
  marimo: [
    [
      msg("Reactive cells"),
      msg("Change a value and watch the calculations that use it update."),
      msg("See which cells depend on a calculation."),
    ],
    [
      msg("Interactive controls"),
      msg("Connect a slider to a chart to explore a range of values."),
      msg("Filter a table to focus on specific rows."),
    ],
    [
      msg("Portable notebooks"),
      msg("Save the notebook as a Python file to keep working locally."),
      msg("Run the saved Python file as a script."),
    ],
  ],
  drawdb: [
    [
      msg("Tables"),
      msg("Add columns and choose a data type for each field."),
      msg("Import a SQL schema to start with existing tables."),
    ],
    [
      msg("Relationships"),
      msg("Connect keys to show how records fit together."),
      msg("Trace a foreign key back to its primary key."),
    ],
    [
      msg("SQL"),
      msg("Switch from the diagram to the generated database definition."),
      msg("Generate SQL for PostgreSQL or MySQL."),
    ],
  ],
  figcraft: [
    [
      msg("Interface design"),
      msg("Arrange text, images and controls in frames for phones, tablets and desktops."),
      msg("Use auto layout to keep spacing consistent when labels grow or screens change size."),
    ],
    [
      msg("Design systems"),
      msg("Build reusable components for buttons, menus and entire sections of a screen."),
      msg(
        "Share styles and color variables across screens so a design change carries through the product.",
      ),
    ],
    [
      msg("Prototypes and handoff"),
      msg(
        "Connect screens with interactions and transitions to demonstrate how the product should feel.",
      ),
      msg(
        "Add notes for developers and inspect sizes, spacing and component properties in Developer Mode.",
      ),
    ],
  ],
  photocraft: [
    [
      msg("Photo editing"),
      msg("Crop and straighten a shot, adjust exposure and bring out detail in shadows."),
      msg("Fine-tune colors across the whole photo or limit a correction to one area."),
    ],
    [
      msg("Compositing and illustration"),
      msg("Select a subject and use masks to blend it into a new background."),
      msg(
        "Combine photographs with brushwork, editable text and vector shapes on separate layers.",
      ),
    ],
    [
      msg("Layered Photoshop files"),
      msg("Open, edit and save layered PSD documents to continue work started in Photoshop."),
      msg(
        "Keep text, masks and adjustments editable so you can revisit the design after sharing a finished image.",
      ),
    ],
  ],
  vectorcraft: [
    [
      msg("Drawing and typography"),
      msg("Sketch curves with the pen tool and refine their shape by moving points and handles."),
      msg("Combine text and custom lettering with artwork on the same canvas."),
    ],
    [
      msg("Shape and color"),
      msg("Cut, join and overlap shapes to build complex illustrations from simple pieces."),
      msg("Add depth with gradients, blends and color meshes that you can adjust later."),
    ],
    [
      msg("Reusable artwork"),
      msg("Keep repeated elements as symbols and update their copies from one original."),
      msg(
        "Organize artwork in layers and use clipping masks to control which parts remain visible.",
      ),
    ],
  ],
  filmcraft: [
    [
      msg("Editing the story"),
      msg("Choose the parts of each recording you want to use and arrange them in sequence."),
      msg("Trim clips and close gaps while keeping the later shots together."),
    ],
    [
      msg("Picture and titles"),
      msg("Stack video tracks to show extra footage over a continuous interview or narration."),
      msg("Match color across shots and add titles and subtitles to guide viewers."),
    ],
    [
      msg("Sound and playback"),
      msg("Balance dialogue, music and effects on separate audio tracks."),
      msg("Preview the whole edit and adjust volume over time so speech stays clear."),
    ],
  ],
  lightcraft: [
    [
      msg("Photo library"),
      msg("Browse photos by folder and use ratings to narrow a shoot down to your favorites."),
      msg("Gather images into collections for projects, clients or portfolios."),
    ],
    [
      msg("RAW development"),
      msg(
        "Adjust exposure, white balance, contrast and detail using the information captured by the camera.",
      ),
      msg("Use masks to brighten a subject or bring back detail in a sky."),
    ],
    [
      msg("Batch editing and export"),
      msg("Apply a set of corrections to photos taken under similar lighting."),
      msg(
        "Compare your edits with earlier versions and export finished images for print or sharing.",
      ),
    ],
  ],
  pdfcraft: [
    [
      msg("Reading and navigation"),
      msg("Search across a document for a phrase and jump directly to each match."),
      msg("Use bookmarks to move between chapters or return to important pages."),
    ],
    [
      msg("Review and annotation"),
      msg("Highlight text and attach comments to the passages you want to discuss."),
      msg("Follow replies in context as you work through a review."),
    ],
    [
      msg("Page management"),
      msg("Combine files, extract selected pages and drag sheets into a new order."),
      msg("Rotate pages that were scanned sideways and add password protection before sharing."),
    ],
  ],
  effectcraft: [
    [
      msg("Motion design"),
      msg("Animate position, scale and opacity by setting key poses on a timeline."),
      msg(
        "Shape acceleration and timing with curves, or link motion to other properties with expressions.",
      ),
    ],
    [
      msg("Compositing"),
      msg("Combine footage with graphics, text and effects in a single shot."),
      msg("Nest compositions to reuse an animated title or sequence across a larger project."),
    ],
    [
      msg("Cameras and output"),
      msg("Arrange layers in 3D space and use cameras and lights to add depth."),
      msg("Preview the animation and queue finished compositions for rendering."),
    ],
  ],
  designcraft: [
    [
      msg("Page layout"),
      msg("Set margins, columns and guides to build a consistent grid."),
      msg("Place images and pull quotes in frames and wrap the surrounding text around them."),
    ],
    [
      msg("Typography"),
      msg("Define paragraph and character styles for headings, captions and body copy."),
      msg("Align lines of text across columns and refine line breaks and hyphenation."),
    ],
    [
      msg("Long documents"),
      msg("Reuse page layouts, running headings and page numbers throughout a publication."),
      msg("Review the complete layout and prepare the finished pages for print."),
    ],
  ],
  wordcraft: [
    [
      msg("Writing and formatting"),
      msg("Apply styles to headings, lists and paragraphs so the document stays consistent."),
      msg("Arrange information in tables and check spelling as you revise."),
    ],
    [
      msg("Research and structure"),
      msg("Build a table of contents from headings and refresh it as sections move."),
      msg("Add citations and footnotes to keep sources close to the text they support."),
    ],
    [
      msg("Review and distribution"),
      msg("Track edits and accept or reject changes before saving a Word document."),
      msg("Use mail merge to personalize a letter for people on a mailing list."),
    ],
  ],
  soundcraft: [
    [
      msg("Recording and arrangement"),
      msg("Record takes on separate tracks and edit them as clips on a timeline."),
      msg("Move, trim and layer clips to build a song or spoken recording."),
    ],
    [
      msg("Writing music"),
      msg("Compose melodies and chords as MIDI notes in a piano roll."),
      msg("Adjust timing, note length and playing strength to shape the performance."),
    ],
    [
      msg("Mixing"),
      msg(
        "Balance levels, add effects and route several instruments through a shared mixer channel.",
      ),
      msg("Automate changes over time and export a finished mix or separate stems."),
    ],
  ],
  deckcraft: [
    [
      msg("Slide design"),
      msg("Choose a theme and use slide layouts to position titles, text and images."),
      msg("Customize the slide size and arrange objects on the canvas."),
    ],
    [
      msg("Visual storytelling"),
      msg("Turn numbers into charts or use tables for values people need to compare."),
      msg("Add illustrations, photos and shapes to explain an idea visually."),
    ],
    [
      msg("Presenting and sharing"),
      msg("Rehearse transitions and present the deck full screen."),
      msg("Open and save PowerPoint files to continue editing with people who use other tools."),
    ],
  ],
  cadcraft: [
    [
      msg("Precision drafting"),
      msg("Draw lines, arcs and shapes with drawing tools or the command line."),
      msg("Snap to endpoints, intersections and centers to connect geometry accurately."),
    ],
    [
      msg("Organized drawings"),
      msg("Separate walls, fixtures and dimensions into layers you can show or hide."),
      msg("Create reusable blocks for elements such as doors and fixtures repeated across a plan."),
    ],
    [
      msg("Technical documentation"),
      msg("Add measurements and hatching to communicate sizes and materials."),
      msg(
        "Prepare sheets for printing or exchange drawings with other CAD tools through DXF files.",
      ),
    ],
  ],
  gridcraft: [
    [
      msg("Tables and calculations"),
      msg("Arrange records in rows and columns, then sort and filter the values you need."),
      msg("Use formulas and cell references to calculate totals and compare scenarios."),
    ],
    [
      msg("Data analysis"),
      msg("Summarize a large table by category or date with a pivot table."),
      msg("Apply formatting rules to flag unusually high or low values."),
    ],
    [
      msg("Charts and reporting"),
      msg("Create charts that update when the underlying numbers change."),
      msg("Place small trend lines inside cells to compare patterns across many rows at a glance."),
    ],
  ],
  texturecraft: [
    [
      msg("Painting in 3D"),
      msg("Rotate a model as you paint and inspect the flat texture beside it."),
      msg("Work in layers so you can change markings, dirt and finishes independently."),
    ],
    [
      msg("Surface detail"),
      msg("Control how metallic, rough or glossy different parts of the object appear."),
      msg(
        "Use masks and information from the model’s shape to put wear on edges and dirt in crevices.",
      ),
    ],
    [
      msg("Textures for games"),
      msg("Transfer small details from a complex model to a simpler one through baking."),
      msg("Reuse materials across objects and export texture maps for a game engine."),
    ],
  ],
  materialcraft: [
    [
      msg("Visual material design"),
      msg(
        "Connect shapes, noise patterns and filters in a graph that shows how each part contributes.",
      ),
      msg("Use masks to mix surfaces and control where details appear."),
    ],
    [
      msg("Interactive previews"),
      msg("Compare a flat texture with the way it looks wrapped around a 3D object."),
      msg(
        "Check how light reflects from the surface and where a repeating pattern might show seams.",
      ),
    ],
    [
      msg("Reusable textures"),
      msg("Adjust a few controls to create different versions of the same material."),
      msg("Export color, roughness and surface detail maps for use in a 3D scene or game."),
    ],
  ],
  solidcraft: [
    [
      msg("Measured sketches"),
      msg("Draw profiles with lines, arcs and circles and specify their dimensions."),
      msg("Keep edges parallel, holes centered and other relationships intact as you edit."),
    ],
    [
      msg("Solid modeling"),
      msg("Pull a flat outline into a solid or spin it around an axis to make a round part."),
      msg(
        "Cut openings, hollow out a body, round corners and repeat features such as mounting holes.",
      ),
    ],
    [
      msg("Design revisions"),
      msg("Return to an earlier step in the feature history to revise the design."),
      msg("Check how a change to the original sketch affects the finished part."),
    ],
  ],
  notecraft: [
    [
      msg("Freeform notes"),
      msg("Type wherever you want on a page and add handwriting or drawings around the text."),
      msg("Bring in images to capture what you saw alongside what you wrote."),
    ],
    [
      msg("Project notebooks"),
      msg("Organize pages into sections for subjects, clients or ongoing projects."),
      msg("Keep attachments and PDFs with the notes that explain why they matter."),
    ],
    [
      msg("Local files"),
      msg("Move or reorganize sections as the project grows."),
      msg("Back up the notebook folder or use your preferred file sync service across devices."),
    ],
  ],
  mailcraft: [
    [
      msg("Email and search"),
      msg(
        "Read related messages together and browse folders without opening a separate window for every email.",
      ),
      msg("Search across mailboxes by sender, date or attachment to find an earlier exchange."),
    ],
    [
      msg("Inbox organization"),
      msg("Use categories and flags to group conversations and mark work that needs a response."),
      msg("Create rules to organize incoming messages by sender or subject."),
    ],
    [
      msg("Calendar and tasks"),
      msg("Switch to the calendar to check appointments while planning a reply."),
      msg(
        "Keep the people you contact and the tasks you need to follow up on alongside your mail.",
      ),
    ],
  ],
  anicraft: [
    [
      msg("Drawing and characters"),
      msg("Create editable shapes and refine their outlines with points and curves."),
      msg("Turn artwork into reusable symbols for characters, backgrounds and props."),
    ],
    [
      msg("Frame-by-frame animation"),
      msg("Place key drawings on a layered timeline to plan a scene."),
      msg("See neighboring drawings through the current frame to judge spacing and movement."),
    ],
    [
      msg("Motion and timing"),
      msg("Animate changes in position and shape between keyframes."),
      msg("Use curves to control the pace of a movement and guides to define the path it follows."),
    ],
  ],
  fontcraft: [
    [
      msg("Font browsing"),
      msg("Explore typefaces by family and see the weights and styles available for each one."),
      msg("Preview your own text to judge how a headline or paragraph will look."),
    ],
    [
      msg("Type comparison"),
      msg("Place several families side by side at the same size."),
      msg("Inspect individual characters and check whether a font covers the languages you need."),
    ],
    [
      msg("Collections and search"),
      msg("Group favorites into collections and tag fonts by project or purpose."),
      msg(
        "Filter the library by designer, format or writing system and review family and license details.",
      ),
    ],
  ],
  loopcraft: [
    [
      msg("Beat making"),
      msg("Build drum patterns in the channel rack and hear them repeat as you edit."),
      msg("Layer percussion, bass and synthesizers to find the sound of a section."),
    ],
    [
      msg("Melody and harmony"),
      msg("Draw notes and chords in the piano roll and adjust their timing and length."),
      msg("Vary how strongly notes play to give a pattern accents and movement."),
    ],
    [
      msg("Arrangement and mixing"),
      msg("Place patterns on a playlist to build an intro, verses and a chorus."),
      msg("Balance instrument levels and automate changes in the sound as the song develops."),
    ],
  ],
  stencilcraft: [
    [
      msg("Vector design"),
      msg("Draw shapes, combine paths and arrange lettering into a single design."),
      msg("Mirror artwork or repeat a motif to make borders and patterns."),
    ],
    [
      msg("Cut planning"),
      msg("Add narrow bridges to hold enclosed areas in place, like the center of a letter O."),
      msg("Inspect the design at cutting size to catch fragile connections."),
    ],
    [
      msg("Production"),
      msg("Account for the width of material removed by a cut."),
      msg("Divide large designs into sections and prepare the finished paths for cutting."),
    ],
  ],
  markmap: [
    [
      msg("From notes to map"),
      msg("Write headings and nested lists to describe the structure of a subject."),
      msg("Keep supporting text, links and code near the idea they explain."),
    ],
    [
      msg("Exploration"),
      msg(
        "Collapse branches to see the overall structure and expand one topic to explore it in depth.",
      ),
      msg("Pan and zoom around larger maps during a study session or presentation."),
    ],
    [
      msg("Presentation and sharing"),
      msg("Choose how much of the map is expanded when a reader first opens it."),
      msg("Share an interactive page and keep the Markdown as an editable source."),
    ],
  ],
  opencut: [
    [
      msg("Video editing"),
      msg("Arrange clips in the order you want viewers to see them."),
      msg(
        "Trim the beginning and end of each shot and adjust playback speed to change the pacing.",
      ),
    ],
    [
      msg("Layers and sound"),
      msg("Place titles and graphics above footage so they appear at the right moment."),
      msg("Add an audio track and line up music or narration with the picture."),
    ],
    [
      msg("Playback and export"),
      msg("Preview the whole sequence to check transitions between shots and the timing of text."),
      msg("Export the finished edit as a video to share outside the editor."),
    ],
  ],
  mermaid: [
    [
      msg("Diagram types"),
      msg(
        "Map a decision with a flowchart or show messages between services in a sequence diagram.",
      ),
      msg("Plan milestones and dependencies on a Gantt chart."),
    ],
    [
      msg("Live editing"),
      msg("Start from an example and edit the labels and connections alongside the preview."),
      msg("Use syntax feedback to find a mistake and see the drawing update as you correct it."),
    ],
    [
      msg("Sharing and documentation"),
      msg("Export an SVG for a document or keep the diagram text alongside your code."),
      msg(
        "Share a view-only link for readers or an editable copy for someone building on your work.",
      ),
    ],
  ],
  skyline: [
    [
      msg("Messaging"),
      msg("Sign in with your Telegram account to read and send messages as usual."),
      msg("Sponsored messages stay visible, as Telegram requires of every client."),
    ],
    [
      msg("Ask Claude privately"),
      msg("Open the Claude panel beside the message box to ask a question in private."),
      msg("It sees only what you type there. Nothing is posted to the chat or saved as a draft."),
    ],
    [
      msg("Open source"),
      msg("Skyline is a modified copy of Telegram Web A under the GPL-3.0 license."),
      msg("It is an unofficial client that Telegram does not make, endorse or support."),
    ],
  ],
  mailspring: [
    [
      msg("Mail on your computer"),
      msg("Add accounts over IMAP and read conversations as threads."),
      msg("Mail is synced and stored on this Mac by Mailspring's own sync engine."),
    ],
    [
      msg("Keyboard-first mod"),
      msg("Press Cmd+Shift+P to find any mail command and run it without the mouse."),
      msg("Turn the mod off to return to stock Mailspring."),
    ],
    [
      msg("Open source"),
      msg("Agent-Native builds the GPL-3.0 source on your Mac, so you can edit it and revert."),
      msg("It is an unofficial build that Mailspring's authors do not make or endorse."),
    ],
  ],
  squoosh: [
    [
      msg("Image optimization"),
      msg("Resize the image to the dimensions you need and try different output formats."),
      msg("Adjust quality and see the resulting file size change before you download."),
    ],
    [
      msg("Visual comparison"),
      msg("Drag a divider across the image to compare the same area before and after compression."),
      msg("Zoom in to check fine details, sharp edges and text for visible artifacts."),
    ],
    [
      msg("Local processing"),
      msg("The browser processes the image on your device."),
      msg("Download the version that gives you the right balance of quality and file size."),
    ],
  ],
  plannotator: [
    [
      msg("Edit the plan"),
      msg("Choose Edit to replace the sample text with your own Markdown."),
      msg("Save your changes to review the updated plan."),
    ],
    [
      msg("Comment in context"),
      msg("Select a passage to attach a comment directly to it."),
      msg("Flag an unclear requirement or suggest a change beside the step it affects."),
    ],
    [
      msg("Collect feedback"),
      msg("Choose Send to bring the review notes back to this tab."),
      msg("Copy the feedback into a message or document to share it yourself."),
    ],
  ],
  worldmonitor: [
    [
      msg("Interactive world map"),
      msg("Zoom from a global view into a country or region you want to follow."),
      msg("Choose layers to see events alongside weather, trade routes and infrastructure."),
    ],
    [
      msg("News and context"),
      msg("Read headlines from multiple sources and locate the places behind a story."),
      msg("Compare developments in nearby regions without switching between separate maps."),
    ],
    [
      msg("Public dashboard"),
      msg("Open the live website in its own tab and choose the panels you want to see."),
      msg("The tab starts fresh each time. Closing it clears your dashboard settings."),
    ],
  ],
  jsoncrack: [
    [
      msg("Interactive diagrams"),
      msg("Paste JSON, YAML, CSV or XML and explore a graph beside the original text."),
      msg(
        "Expand a branch to follow a value from its parent record through several levels of nesting.",
      ),
    ],
    [
      msg("Search and validation"),
      msg("Use JSONPath to isolate the fields you need from a larger file."),
      msg(
        "Check the structure for formatting problems and convert data between supported formats.",
      ),
    ],
    [
      msg("Code and documentation"),
      msg("Generate TypeScript types or a JSON Schema from a sample."),
      msg("Export the graph as an image to include in a technical guide or design discussion."),
    ],
  ],
  stackedit: [
    [
      msg("Writing and preview"),
      msg("Use formatting controls or type Markdown directly to structure your document."),
      msg("Scroll the draft and preview together to check how each section will look."),
    ],
    [
      msg("Document organization"),
      msg("Keep related documents together in a workspace and switch between drafts."),
      msg("Connect Google Drive, Dropbox or GitHub to sync files with an existing collection."),
    ],
    [
      msg("Publishing"),
      msg("Check the finished layout and apply custom styles before publishing."),
      msg("Share a document as Markdown or HTML, or publish to a connected blogging service."),
    ],
  ],
  svgedit: [
    [
      msg("Vector drawing"),
      msg("Build illustrations from lines, shapes and freehand paths."),
      msg("Reshape a curve by moving individual points and their handles."),
    ],
    [
      msg("Layout and styling"),
      msg("Arrange shapes and text on the canvas and align related objects."),
      msg("Change colors, outlines and fills without redrawing the artwork."),
    ],
    [
      msg("Editable files"),
      msg("Import existing artwork as a starting point for a new design."),
      msg(
        "Save an SVG you can use on a website, reopen for revisions or edit in another vector tool.",
      ),
    ],
  ],
  jspaint: [
    [
      msg("Drawing and color"),
      msg(
        "Sketch with a pencil or brush, spray color with the airbrush and fill large areas in one click.",
      ),
      msg("Add text, lines and geometric shapes to a drawing."),
    ],
    [
      msg("Image editing"),
      msg("Select part of an image to move or copy it, or resize and rotate the whole canvas."),
      msg("Zoom in for individual pixels and erase areas to create transparency."),
    ],
    [
      msg("Experimenting with edits"),
      msg("Return to an earlier point in the undo history to try a different direction."),
      msg("Keep alternate branches of the drawing available while you compare the results."),
    ],
  ],
  graphviz: [
    [
      msg("Automatic layout"),
      msg("Define the items in your diagram and the relationships between them."),
      msg("Let the layout engine rearrange the graph as connections change."),
    ],
    [
      msg("Live editing"),
      msg("See the text and rendered diagram alongside each other."),
      msg("Adjust labels and connections to make a complex system easier to follow."),
    ],
    [
      msg("Sharing"),
      msg("Open an existing definition from a shared link or a GitHub gist."),
      msg(
        "Hide the editing controls to present the diagram and return to the source for revisions.",
      ),
    ],
  ],
  excalidraw: [
    [
      msg("Sketch freely"),
      msg("Mix freehand drawings, text, shapes and images on a canvas that grows with your ideas."),
      msg("Move boxes around a flowchart and the arrows stay connected."),
    ],
    [
      msg("Think together"),
      msg("Invite others to draw on the same board in real time."),
      msg(
        "Group related sketches in frames so you can walk through a proposal one part at a time.",
      ),
    ],
    [
      msg("Reuse and share"),
      msg("Save frequently used shapes and diagrams in a personal library."),
      msg(
        "Keep an editable drawing for later or export a PNG or SVG for a document or presentation.",
      ),
    ],
  ],
  t3: [
    [
      msg("Work with coding agents"),
      msg("Ask an agent to explore a codebase, implement a feature or investigate a failing test."),
      msg(
        "Follow commands and file changes as they happen, and respond when the agent needs a decision.",
      ),
    ],
    [
      msg("Run tasks in parallel"),
      msg("Keep each task in a separate thread, organized by project."),
      msg(
        "Give a thread its own Git worktree so you can try another approach without disturbing work in progress.",
      ),
    ],
    [
      msg("Review and ship"),
      msg(
        "Read the diff alongside the conversation to see how the implementation matches your request.",
      ),
      msg("Commit changes, push a branch and open a pull request from the workspace."),
    ],
  ],
  "agent-native-git": [
    [
      msg("Ask Agent"),
      msg("Enable this mod to ask a connected agent about a diff line or hunk."),
      msg(
        "The assistant receives the repository, branch, commit, file, line range and selected diff.",
      ),
    ],
    [
      msg("Review since last pass"),
      msg("Enable this mod to review only changes since the last pass."),
      msg(
        "Findings appear as badges on the exact diff lines and stay on this computer. Nothing is posted to GitHub.",
      ),
    ],
    [
      msg("Built and kept on this Mac"),
      msg(
        "Built on this Mac from pinned open source after it asks to start. It needs about 6 GB of free space and Apple silicon.",
      ),
      msg(
        "It has no GitHub sign-in, update check or usage reporting. Pushes and pulls use your own Git credentials.",
      ),
    ],
  ],
  appflowy: [
    [
      msg("Notes, docs and databases"),
      msg("Write pages with headings, lists, tables and images, and organize them in a sidebar."),
      msg("Turn a list into a board, grid or calendar when you need to track many items."),
    ],
    [
      msg("Stays on this Mac"),
      msg(
        "Built on this Mac from AppFlowy's open source, with its own local workspace. No account, server or sync is set up.",
      ),
      msg(
        "Bring pages from Notion by importing its Markdown and CSV export. Notion sync is not included.",
      ),
    ],
    [
      msg("Ask an assistant about selected text"),
      msg(
        "Select text in the AppFlowy you build here and ask an assistant you choose to improve it.",
      ),
      msg("Only the selection and your question are sent. Nothing is edited for you."),
    ],
  ],
  dbeaver: [
    [
      msg("Browse and query"),
      msg("Open tables, follow relationships and run queries against the database you connect."),
      msg("Work with PostgreSQL, MySQL, SQLite, DuckDB and many other databases in one window."),
    ],
    [
      msg("Ask about selected SQL"),
      msg("Select a query, right-click and ask an assistant to explain it or find problems."),
      msg("Only the selection and your question are sent. Nothing runs and no results are shared."),
    ],
    [
      msg("Make it yours"),
      msg(
        "Edit the full Community source, rebuild it on this Mac and keep the build once you like it.",
      ),
      msg("Roll back to the official app at any time."),
    ],
  ],
  zen: [
    [
      msg("Workspaces"),
      msg("Group tabs by project in the vertical sidebar."),
      msg("Switch between projects without closing a page."),
    ],
    [
      msg("Split View and Glance"),
      msg("Keep a source and your notes side by side."),
      msg("Open a link over the current page and dismiss it when you’re done."),
    ],
    [
      msg("A separate browser profile"),
      msg("Start with a fresh set of bookmarks and tabs."),
      msg("Customize the layout here without changing your regular Zen profile."),
    ],
  ],
  brave: [
    [
      msg("Shields"),
      msg("Block ads and cross-site trackers by default."),
      msg("Adjust protection for a single site from the address bar."),
    ],
    [
      msg("Ask Leo"),
      msg("Summarize an article or translate a passage in Brave’s sidebar."),
      msg("Leo is Brave’s own assistant and uses its own settings."),
    ],
    [
      msg("A separate browser profile"),
      msg("Keep research tabs apart from your everyday browsing."),
      msg("Change this layout without changing your regular Brave profile."),
    ],
  ],
  zed: [
    [
      msg("Native speed in its own window"),
      msg(
        "Opens the verified official Zed macOS release directly in its own native window with no wrapper screen.",
      ),
      msg(
        "Launches with an isolated Agent-Native user-data folder so your personal Zed install and ~/.config/zed stay untouched.",
      ),
    ],
    [
      msg("Reversible starter mods"),
      msg(
        "Turn on Assistant handoff & Git tasks or Focused editor defaults inside your isolated profile and turn either off cleanly.",
      ),
      msg(
        "Removing Zed from My Apps keeps your isolated profile data and leaves any personal Zed install intact.",
      ),
    ],
    [
      msg("Prompt-driven customization"),
      msg(
        "Open an agent chat scoped only to Zed's isolated settings, keymaps and tasks, with one-click rollback.",
      ),
      msg(
        "Zed is open source (GPL-3.0 / Apache-2.0). Agent-Native distributes no modified binary and is not endorsed by Zed Industries.",
      ),
    ],
  ],
  ghostty: [
    [
      msg("Native macOS terminal in its own window"),
      msg(
        "Opens the verified official Ghostty macOS release directly in its own native window with no wrapper screen.",
      ),
      msg(
        "Loads only Agent-Native's isolated Ghostty config so your personal Ghostty install and global settings stay untouched.",
      ),
    ],
    [
      msg("Reversible starter mods"),
      msg(
        "Turn on Assistant scrollback & screen handoff or macOS comfort & quick terminal in a separate managed config layer.",
      ),
      msg(
        "Your personal overrides in user.ghostty stay preserved when mods change or when Ghostty is removed from My Apps.",
      ),
    ],
    [
      msg("Prompt-driven customization"),
      msg(
        "Open an agent chat scoped only to Ghostty's isolated profile config, with one-click snapshot rollback.",
      ),
      msg(
        "Ghostty is MIT-licensed open source. Agent-Native distributes no modified binary and is not endorsed by the Ghostty project.",
      ),
    ],
  ],
  hyperframes: [
    [
      msg("Video and motion graphics"),
      msg("Layer titles, images and animation over recorded footage."),
      msg("Use web layouts and styling to make a video match an existing product or brand."),
    ],
    [
      msg("Timeline editing"),
      msg(
        "Arrange scenes and audio on the same timeline and check the timing of captions and transitions.",
      ),
      msg("Scrub through a sequence or play it back to judge the pacing."),
    ],
    [
      msg("Working in Agent-Native"),
      msg("Open one local Studio project, edit it and preview the result."),
      msg(
        "The embedded editor has no export command. Use the full HyperFrames toolchain to render an MP4.",
      ),
    ],
  ],
  posthog: [
    [
      msg("Product analytics"),
      msg("Open dashboards and insights from your own PostHog Cloud project."),
      msg("Filter a chart by date range or breakdown the way you do on the PostHog website."),
    ],
    [
      msg("Local customization"),
      msg(
        "Change how this window looks, such as a denser dashboard layout, with mods you can turn off.",
      ),
      msg("Mods change only this window on this device. They never edit your PostHog project."),
    ],
    [
      msg("Working in Agent-Native"),
      msg("Mention @Claude on a selected chart to ask about the numbers it shows."),
      msg("Sign in with your PostHog account. Your project data stays in PostHog Cloud."),
    ],
  ],
  univer: [
    [
      msg("Spreadsheets"),
      msg("Build sheets with formulas, formatting, filters, sorting and comments."),
      msg("Each finished edit saves on this Mac, so your sheet is there when you open it again."),
    ],
    [
      msg("Local customization"),
      msg("Add a formula helper or an Ask button with mods you can turn off."),
      msg("Mods change only this window on this device. They never change your cell data."),
    ],
    [
      msg("Working in Agent Native"),
      msg("Ask your agent about the cells you select. You see what is shared before you send it."),
      msg(
        "Nothing leaves your Mac unless you press Ask. Excel file import and export are not included.",
      ),
    ],
  ],
  syncthing: [
    [
      msg("Your devices, no cloud"),
      msg("Folders copy straight between your own devices, encrypted on the way."),
      msg("Choose what to share and what each device may change."),
    ],
    [
      msg("Private until you say so"),
      msg("A new copy shares nothing, and no discovery, relay or usage report is switched on."),
      msg("Turn each of them on from Syncthing's own settings when you want them."),
    ],
    [
      msg("Working in Agent Native"),
      msg("The Sync help mod copies a short status, with no names or paths, for an assistant."),
      msg("The Sync summary mod shows how many folders are up to date at the top of the page."),
    ],
  ],
  memos: [
    [
      msg("Quick notes"),
      msg("Write a thought in a line or two and tag it with #topics to find it later."),
      msg("Attach images and files, and search every note from one place."),
    ],
    [
      msg("Private by design"),
      msg("Notes live in one local database in this app's own folder on this Mac."),
      msg("Nothing is hosted for you, so there is no server to run or pay for."),
    ],
    [
      msg("Working in Agent Native"),
      msg(
        "The first sign-up creates the owner account for this copy only. Pick any name and password.",
      ),
      msg("Turn on the journal shortcut in Mods to start today's note with Option J."),
    ],
  ],
  comfyui: [
    [
      msg("Node workflows"),
      msg("Build image workflows by joining nodes on a canvas."),
      msg("Open Workflows and choose start-here-no-model to run an image without any model."),
    ],
    [
      msg("Private by design"),
      msg("Your workflows and images are stored in this app's own folder on this Mac."),
      msg("Nothing is downloaded or sent anywhere until you add your own models."),
    ],
    [
      msg("Working in Agent Native"),
      msg("Runs on Apple silicon Macs with macOS 14 or later, on the CPU."),
      msg("Turn on the image starter in Mods to add the starter graph with Option G."),
    ],
  ],
  "open-webui": [
    [
      msg("Chat workspace"),
      msg("Keep conversations, prompts and notes together in one private place."),
      msg("Connect a model you run yourself or a provider you already use, when you want to."),
    ],
    [
      msg("Private by design"),
      msg("Everything is stored in one local database in this app's own folder on this Mac."),
      msg("Nothing is connected, announced or sent anywhere until you add a model."),
    ],
    [
      msg("Working in Agent Native"),
      msg(
        "The first sign-up creates the owner account for this copy only. Pick any name and password.",
      ),
      msg("Document search is not part of this edition. Chat, prompts and notes are."),
    ],
  ],
  openclaw: [
    [
      msg("Local agent workspace"),
      msg("Chat with agents, inspect tool runs and manage sessions in OpenClaw's Control UI."),
      msg("Connect your own model provider inside this copy when you are ready."),
    ],
    [
      msg("Private by design"),
      msg("Runs in its own private profile folder on this Mac without touching global config."),
      msg("Channels, cron jobs, update checks and local discovery stay off by default."),
    ],
    [
      msg("Working in Agent Native"),
      msg("Turn on Prompt Preflight & Action Guard in Mods to check risky cues before sending."),
      msg(
        "Use Redacted Session Brief in Mods to copy a clean Markdown handoff with Option+Shift+E.",
      ),
    ],
  ],
  opencode: [
    [
      msg("Coding agent"),
      msg(
        "Ask an agent to read, edit and run code in a local project, with each step shown as it happens.",
      ),
      msg("Keep several sessions per project and return to an earlier one."),
    ],
    [
      msg("Your own provider"),
      msg(
        "Connect an API key for the model service you already use, including Claude, GPT and Gemini.",
      ),
      msg("Keys and sessions stay in a private profile on this computer."),
    ],
    [
      msg("Working in Agent-Native"),
      msg(
        "Runs the OpenCode release and its web interface locally. Sign-in pages that open a browser window are not supported, so use an API key.",
      ),
      msg("Add a progress marker to the review panel with a reversible mod."),
    ],
  ],
  "code-server": [
    [
      msg("Full code editor in a tab"),
      msg(
        "Edit code with syntax highlighting, multi-file search, Git diffs and an integrated terminal directly inside Agent-Native.",
      ),
      msg("Switch project folders at any time from the tab bar without exposing your home folder."),
    ],
    [
      msg("Open VSX and private profile"),
      msg(
        "Install community extensions from Open VSX into an isolated profile that stays separate from any editor already on your Mac.",
      ),
      msg("Telemetry, update checks and Microsoft Marketplace connections are turned off."),
    ],
    [
      msg("Working in Agent-Native"),
      msg(
        "Runs the pinned coder/code-server release over a private local socket behind a per-launch gateway.",
      ),
      msg(
        "Use optional reversible mods to send selections to a local assistant or dim extra chrome.",
      ),
    ],
  ],
  orca: [
    [
      msg("Parallel development"),
      msg("Start independent workspaces backed by Git worktrees so edits stay separate."),
      msg("Ask a coordinator agent to divide a larger change among workers."),
    ],
    [
      msg("Local and remote work"),
      msg("Work on your computer or connect to a remote machine where agents can keep running."),
      msg("Switch between chat and terminal output to follow a task or investigate a failure."),
    ],
    [
      msg("Code review"),
      msg("Inspect the files and diff for each branch before combining the work."),
      msg(
        "Keep a pull request open for review while another workspace continues with the next task.",
      ),
    ],
  ],
  "mail-2": [
    [
      msg("Inbox triage"),
      msg("Scan messages by priority and flag threads that need a closer look."),
      msg("Move between conversations with keyboard shortcuts while you work through unread mail."),
    ],
    [
      msg("Search and replies"),
      msg("Find an earlier exchange by sender or subject."),
      msg("Read the conversation in order and draft a reply with the previous messages in view."),
    ],
    [
      msg("Follow-ups"),
      msg("Set a reminder to revisit a conversation if you haven’t heard back."),
      msg("Review outstanding threads together so a request doesn’t disappear under new mail."),
    ],
  ],
  "calendar-2": [
    [
      msg("Schedule views"),
      msg("Move between day, week and month views to plan at different scales."),
      msg("Search for a meeting and check its time, details and guest list."),
    ],
    [
      msg("Meeting planning"),
      msg("Compare calendars to find a time that works for the people you’re inviting."),
      msg("Change a single meeting or update the whole series when a regular commitment moves."),
    ],
    [
      msg("Booking links"),
      msg("Set the hours you want to make available for appointments."),
      msg("Share a link so guests can choose a time without a long email exchange."),
    ],
  ],
  "content-2": [
    [
      msg("Writing and collaboration"),
      msg("Combine blocks of formatted text into a brief, guide or meeting note."),
      msg("Share a page with teammates and keep comments alongside the content under review."),
    ],
    [
      msg("Knowledge base"),
      msg("Nest related pages under a common topic to build a browsable handbook."),
      msg("Use favorites, recent pages and search to find information across the workspace."),
    ],
    [
      msg("Project tracking"),
      msg("Organize work in collections with a row for each item."),
      msg("Track status and due dates, then check upcoming work from the home view."),
    ],
  ],
  "slack-2": [
    [
      msg("Priority inbox"),
      msg("See unread activity from channels, direct messages and threads together."),
      msg(
        "Review important conversations first and return to the other updates when you have time.",
      ),
    ],
    [
      msg("Channels and messages"),
      msg("Follow shared discussions in channels or open a direct conversation with a teammate."),
      msg("React to a message for a quick acknowledgment without adding another reply."),
    ],
    [
      msg("Threaded discussions"),
      msg("Open a thread beside the channel to see what prompted the exchange."),
      msg("Read and respond to replies without losing your place in the main conversation."),
    ],
  ],
  "merge-2": [
    [
      msg("Review queue"),
      msg("Group pull requests by repository to focus on a single project."),
      msg("Switch to priority grouping to see which reviews need attention first."),
    ],
    [
      msg("Changes and discussion"),
      msg("Browse changed files and compare the old and new code in a diff."),
      msg("Jump from a comment to the lines it refers to and read the surrounding discussion."),
    ],
    [
      msg("Merge readiness"),
      msg("Check build and test results alongside the proposed change."),
      msg(
        "Review the latest conversation and outstanding feedback before deciding whether the change is ready.",
      ),
    ],
  ],
  clips: [
    [
      msg("Screen recording"),
      msg("Capture your screen with a camera overlay so viewers can see you as you present."),
      msg("Pause during interruptions and trim the beginning or end before sharing."),
    ],
    [
      msg("Search and playback"),
      msg("Use the generated summary and chapters to scan a longer recording."),
      msg("Search the transcript for a phrase and jump straight to that point in the video."),
    ],
    [
      msg("Sharing"),
      msg("Choose who can open each recording and send a link to the people who need it."),
      msg("Share a clip in Slack so teammates can see a preview in the conversation."),
    ],
  ],
  design: [
    [
      msg("Prototype creation"),
      msg("Describe a screen and the interactions you want to try."),
      msg("Start from an existing page or image to guide the structure and visual style."),
    ],
    [
      msg("Visual editing"),
      msg("Adjust text, colors, layout and spacing while looking at the prototype."),
      msg(
        "Attach feedback directly to an element and save design preferences for consistent revisions.",
      ),
    ],
    [
      msg("Review and export"),
      msg("Share a fixed view of the design as a PDF for review."),
      msg("Export the working HTML or a ZIP of project files for development."),
    ],
  ],
};
const modFeatures: Readonly<Record<string, readonly string[]>> = {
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
  "calendar-conflict-preview": [
    msg("The preview checks your calendar only. Guests may still be busy."),
    msg("Save the new time or undo the preview to keep the original."),
  ],
  "mail-unanswered-questions": [
    msg("Select a question to highlight it in the original message."),
    msg("Insert a starting point for your answer, then edit it or undo the insertion."),
  ],
  "merge-review-draft-tray": [
    msg("Select a line number to jump to the change."),
    msg("Discard a draft or undo the deletion without submitting your review."),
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
  rows: [msg("Scan more threads at once while keeping your folder order.")],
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
    msg("The change applies wherever {appName} uses its shared control radius."),
  ],
  scrollbar: [
    msg("Try dragging the handle in a long conversation."),
    msg("The width applies across views that use {appName}’s shared scrollbar style."),
  ],
  "openpencil-comments": [
    msg(
      "Type @Claude in a canvas comment to send the thread and selected frame to your local agent.",
    ),
    msg("Review every reply in this workspace and turn the mod off at any time."),
  ],
  "opendesign-comments": [
    msg(
      "Type @Claude in a design comment to send the thread and pinned element to your local agent.",
    ),
    msg("Review every reply in this workspace and turn the mod off at any time."),
  ],
  "presenton-comments": [
    msg(
      "Use Ask @Claude on a slide to review the exact slide text before sending it to your local agent.",
    ),
    msg("Review every reply on the same slide and turn the mod off at any time."),
  ],
};

// A real request to the agent and what it leaves behind, shown with the app description.
const workflows: Readonly<Record<string, readonly [Workflow, Workflow]>> = {
  "calendar-2": [
    {
      icon: CalendarPlusIcon,
      ask: msg("Add a design review with Maya on Thursday at 2 PM"),
      done: msg("Added to Calendar for Thursday at 2:00 PM"),
    },
    {
      icon: CalendarPlusIcon,
      ask: msg("Find two hours of focus time tomorrow morning"),
      done: msg("Focus block added from 9:00 to 11:00 AM"),
    },
  ],
  "mail-2": [
    {
      icon: MailCheckIcon,
      ask: msg("Reply to the vendor and remind me Friday if they don’t answer"),
      done: msg("Draft ready and a reminder set for Friday"),
    },
    {
      icon: MailCheckIcon,
      ask: msg("Show unanswered questions from this week"),
      done: msg("Four threads are waiting on you"),
    },
  ],
  "content-2": [
    {
      icon: FileTextIcon,
      ask: msg("Turn today’s meeting notes into a project brief"),
      done: msg("Brief created and shared with the team"),
    },
    {
      icon: ListChecksIcon,
      ask: msg("List the open follow-ups from the launch plan"),
      done: msg("Five tasks added with due dates"),
    },
  ],
  "slack-2": [
    {
      icon: MessageSquareTextIcon,
      ask: msg("Catch me up on what I missed in the launch channel"),
      done: msg("Three decisions and two questions for you"),
    },
    {
      icon: MessageSquareTextIcon,
      ask: msg("Draft a reply in the thread about the release date"),
      done: msg("Reply drafted for you to review"),
    },
  ],
  deckcraft: [
    {
      icon: PresentationIcon,
      ask: msg("Build a five-slide pitch from this brief"),
      done: msg("Deck created with a title, story and closing slide"),
    },
    {
      icon: PresentationIcon,
      ask: msg("Add speaker notes to every slide"),
      done: msg("Notes added to all five slides"),
    },
  ],
};

export function StoreHighlights({ id }: { id: string }) {
  const m = useMessages();
  const points = modFeatures[id];
  if (points && Object.hasOwn(modFeatures, id)) {
    return (
      <ul className="mt-3 space-y-2 text-sm leading-relaxed text-foreground/85">
        {points.map((point) => (
          <li key={point} className="flex gap-2">
            <CheckIcon
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 text-muted-foreground"
            />
            <span>{m(point, { appName: T3_APP_NAME })}</span>
          </li>
        ))}
      </ul>
    );
  }
  const features = appFeatures[id];
  if (!features || !Object.hasOwn(appFeatures, id)) return null;
  const asks = Object.hasOwn(workflows, id) ? workflows[id] : undefined;
  return (
    <div className="@container mt-5 max-w-4xl space-y-5 text-sm leading-relaxed">
      {asks ? (
        <dl className="grid gap-x-6 gap-y-3 @2xl:grid-cols-2">
          {asks.map(({ icon: Icon, ask, done }) => (
            <div key={ask} className="space-y-1">
              <dt className="flex items-start gap-2 font-medium">
                <BotIcon
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                />
                <span>{m(ask)}</span>
              </dt>
              <dd className="flex items-start gap-2 text-muted-foreground">
                <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                <span>{m(done)}</span>
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {features.map(([heading, first, second]) => (
        <div key={heading}>
          <h3 className="font-semibold">{m(heading)}</h3>
          <ul className="mt-1 list-disc space-y-1 ps-5 text-foreground/85 marker:text-muted-foreground">
            <li>{m(first)}</li>
            <li>{m(second)}</li>
          </ul>
        </div>
      ))}
    </div>
  );
}
