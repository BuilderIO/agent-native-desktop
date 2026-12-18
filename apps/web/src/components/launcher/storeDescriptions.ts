import { T3_APP_NAME } from "@agent-native/shell/appNames";
import { m } from "~/i18n/messages";
import { msg } from "gt-react";

const descriptions: Readonly<Record<string, string>> = {
  "forms-2": msg(
    "Build a form for a survey, signup or request. Choose the questions, share the form and review the responses in one place.",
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
  "browser-element-picker": msg(
    "Open the browser beside a {appName} chat and select an element on the page. Its name appears in the composer so you can describe the change you want before sending.",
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
  "pdfcraft-ocr": msg(
    "Compare a fresh scan with the text already in your PDF. Replace only the regions that read better in the new scan.",
  ),
  "hyperframes-narration": msg(
    "Listen to a new take before replacing the selected caption. The matching audio changes with the text.",
  ),
  "squoosh-batch": msg(
    "Drop several images into Squoosh and compare their compressed sizes. Save each result as a separate JPEG.",
  ),
  "squoosh-presets": msg(
    "Compress images in one click inside Squoosh, a free local open-source alternative to TinyPNG and ImageOptim. Pick Web AVIF, WebP 80, Social JPG, Tiny PNG (with 256-color palette reduction), or Retina WebP right above the encoder controls while keeping every manual slider intact.",
  ),
  "opencode-review": msg(
    "Mark a changed file as reviewed and move to the next diff. Use the marks to see which files still need a look.",
  ),
  "excalidraw-dark": msg(
    "Follow Desktop’s theme with a true black canvas, keep images true to color, and show matching hex values in the color picker.",
  ),
  "posthog-dense": msg(
    "Show more charts on one screen with shorter rows and tighter gaps. Only this window changes.",
  ),
  "super-productivity-focus3": msg(
    "Pin up to 3 Today tasks and fold the rest into a calm queue while keeping urgent items visible.",
  ),
  "super-productivity-alltasks": msg(
    "See every task across Inbox, projects and backlog in one filterable master list.",
  ),
  "super-productivity-freshstart": msg(
    "Reschedule soft-planned overdue tasks with explicit selection and Undo, leaving deadlines and repeats untouched.",
  ),
  "figcraft-classic": msg(
    "Find Classic UI under View → Panels. Tools dock across the top, with Layers on the left and Design on the right.",
  ),
  "figcraft-swatch-pinning": msg(
    "Add swatch pinning for Figma workflows inside FigCraft, a free open-source Figma alternative. Pin favorite brand and UI colors right inside the color picker, keep them saved across pages and files, click any pinned swatch to apply it, or right-click any page or recent color to pin it immediately.",
  ),
  "figcraft-export-presets": msg(
    "Save time exporting assets in FigCraft, a free open-source Figma alternative. Click once in the Export panel to toggle @1x, @2x, and @3x PNG, SVG, 2x WebP, or a full Retina PNG bundle without rebuilding export rows by hand, while keeping custom rows and live previews intact.",
  ),
  "excalidraw-code": msg(
    "Choose Code window, paste your code and pick a language. Double-click the block to edit it again.",
  ),
  "excalidraw-frame-navigator": msg(
    "Turn Excalidraw, a free open-source alternative to Miro and FigJam, into a crisp slide deck presenter. Step between frames with arrow keys or the floating counter pill, jump to any frame from the menu, and toggle the laser spotlight in one click without leaving your board.",
  ),
  "photocraft-history": msg(
    "Pin a state in History, then drag the divider to compare it with your current image.",
  ),
  "openpencil-comments": msg(
    "Post a canvas comment with @Claude to ask about a layout or color choice. The reply appears on the same thread. Ordinary comments stay local.",
  ),
  openpencil: msg(
    "Open a Figma file, pull a component apart and try a different layout. OpenPencil gives you frames, reusable components and design tokens on a local canvas. Add Canvas comments to ask @Claude about a specific detail and keep the answer beside it. This unofficial build uses OpenPencil’s MIT-licensed source.",
  ),
  openslide: msg(
    "Write a slide as a React component or edit it on the canvas. Rearrange the story, add speaker notes and step through your deck in presentation mode. With Slide comments installed, tag @Claude where a headline needs work. This unofficial local build uses Open Slide’s MIT-licensed source.",
  ),
  "super-productivity": msg(
    "Super Productivity is an open-source to-do list, time tracker and daily planner that keeps your tasks in local browser storage with no account required. Organize tasks across projects, block out your day and install reversible mods for daily focus limits, an All Tasks view and safe overdue resets. This is an unofficial local build of the MIT-licensed app that Agent-Native builds on your computer.",
  ),
  pixelorama: msg(
    "Build a tiny character or a whole landscape with a pixel brush. Separate the background from moving objects on layers, then test the motion in the timeline. Save a copy of your work before closing the tab.",
  ),
  sculta: msg(
    "Describe or script a part and watch it take shape in 3D. Sculta builds watertight solids in your browser, so you can check dimensions and views, then export .glb for the web or .stl, .3mf and .step for printing and CAD. Scripts run locally in this tab. The AI chat needs a Sculta sign-in.",
  ),
  readest: msg(
    "Open a book from your device and adjust the reading view to suit you. Follow the table of contents, mark a passage and revisit your notes as you read.",
  ),
  marimo: msg(
    "Write Python in a browser playground where changing one cell updates the cells that depend on it. The playground runs WebAssembly-compatible packages and starts a temporary session. Download your notebook before closing it.",
  ),
  drawdb: msg(
    "Design a database on a canvas and inspect the SQL it produces. Diagrams stay in this Desktop profile. This tab supports local editing without account sign-in or cloud sharing.",
  ),
  figcraft: msg(
    "FigCraft is an open-source alternative to Figma for designing websites and apps. Lay out screens side by side, turn them into a clickable prototype and try a journey like signing up or checking out before anyone writes code.",
  ),
  photocraft: msg(
    "PhotoCraft is an open-source alternative to Photoshop for editing photos, combining images and creating graphics. You can touch up a portrait, replace the sky in a landscape or turn several photos into a poster. Layers let you change one part of the image while keeping the rest intact.",
  ),
  vectorcraft: msg(
    "VectorCraft is a vector illustration app for logos, icons, lettering and artwork that needs to look sharp at any size. Instead of painting individual pixels, you build a drawing from editable lines and shapes. The same design can fit on a business card or fill a storefront window.",
  ),
  filmcraft: msg(
    "FilmCraft is a video editor for turning raw footage into a finished story. Arrange shots on a timeline, cut between scenes, mix sound and add titles in the same project. Its multitrack layout gives you room to combine an interview with supporting footage, music and captions.",
  ),
  lightcraft: msg(
    "LightCraft is a photo organizer and RAW editor for photographers who work with entire shoots. Import a collection, choose the strongest frames and develop them while preserving the originals. You can give a series a consistent look and still fine-tune individual photos.",
  ),
  pdfcraft: msg(
    "PdfCraft is a PDF reader and editor for reviewing documents and assembling files to share. You can mark up a draft, collect feedback beside the relevant passages and turn several documents into one packet without going back to the apps that created them.",
  ),
  effectcraft: msg(
    "EffectCraft is a motion graphics and visual effects editor for animated titles, explainers and shots built from multiple images. A composition brings video, artwork, type and effects together in layers. You control how each layer moves and how it blends with the others over time.",
  ),
  designcraft: msg(
    "DesignCraft is a desktop publishing app for books, magazines, reports and other publications with many pages. It brings text and images together in precise page layouts. As a story changes length, the text can flow through columns and onto the next page.",
  ),
  wordcraft: msg(
    "WordCraft is a word processor for letters, essays, reports and longer documents. Start with a draft, organize it into sections and work through revisions with tracked changes. Familiar ribbon controls and Word document support make it easy to continue an existing project.",
  ),
  soundcraft: msg(
    "SoundCraft is a recording studio for making music and editing multitrack audio. Capture a performance, arrange recorded material alongside software instruments and mix everything into a finished track. Each voice and instrument stays separate so you can revise one part without recording the rest again.",
  ),
  deckcraft: msg(
    "DeckCraft is a presentation app for building and delivering slide decks. Use it to pitch an idea, teach a lesson or walk a team through results. Themes and reusable layouts keep slides consistent as you combine text, images and data into a story.",
  ),
  cadcraft: msg(
    "CADCraft is a computer-aided design app for precise 2D drawings. Architects, designers and engineers can use it to draft floor plans, technical details and measured layouts. Geometry is defined by dimensions and coordinates so a drawing can communicate how something should be built.",
  ),
  gridcraft: msg(
    "GridCraft is a spreadsheet app for organizing data, calculating results and exploring what changes when the numbers do. Build a budget, compare sales across months or turn a table into a dashboard. Formulas and charts stay connected to the cells behind them.",
  ),
  texturecraft: msg(
    "TextureCraft is a 3D painting app for artists making game props, characters and digital sets. Start with a model and paint directly on its surface. The way light catches a polished edge or a scuffed panel can tell as much of the story as the color.",
  ),
  materialcraft: msg(
    "MaterialCraft is a visual editor for making digital materials such as wood, stone, fabric and metal. You build a surface from a connected set of patterns and effects. Change the recipe to create variations, from clean floor tiles to worn pavement, without repainting the texture.",
  ),
  solidcraft: msg(
    "SolidCraft is a 3D design tool for mechanical parts and objects you plan to build. Start with a measured drawing, turn it into a solid and refine its shape. The model remembers the design steps, so changing a dimension can update all the features that depend on it.",
  ),
  notecraft: msg(
    "NoteCraft is a digital notebook for keeping written notes, sketches and reference material together. A page can hold a diagram alongside meeting notes or a photo beside a handwritten idea. Your notebooks live in ordinary folders on your device, so you decide how to organize and back them up.",
  ),
  mailcraft: msg(
    "MailCraft is a desktop email client that brings messages, appointments, contacts and tasks into one window. A familiar folder list, message list and reading pane let you move through a busy inbox while keeping the current conversation in view.",
  ),
  anicraft: msg(
    "AniCraft is a 2D animation studio for cartoons, characters and motion graphics. Draw with vector tools, arrange artwork on a stage and bring it to life on a timeline. You can draw each frame yourself or let the app create the movement between key poses.",
  ),
  fontcraft: msg(
    "FontCraft is a font manager for designers choosing type for brands, publications and digital products. Bring your font folders into one visual library, compare how different families set the same words and save a shortlist for each project.",
  ),
  loopcraft: msg(
    "LoopCraft is a music production app for building songs from beats, melodies and loops. Start with a short pattern, layer instruments over it and arrange the parts into a complete track. You can change the rhythm or harmony while listening to the rest of the arrangement.",
  ),
  stencilcraft: msg(
    "StencilCraft is a design tool for artwork you plan to cut out of a physical sheet. It helps turn lettering, logos and illustrations into stencils that hold together when cut. You can plan the design, check its structure and prepare it for a laser, vinyl or blade cutter.",
  ),
  markmap: msg(
    "Markmap turns a Markdown outline into an interactive mind map. Headings become branches and the notes beneath them stay connected to the right topic. It’s a way to see how ideas fit together without drawing a diagram or positioning every label by hand.",
  ),
  opencut: msg(
    "OpenCut Classic is a browser-based video editor for making short videos from clips, images and audio. Work directly on a timeline to assemble a rough cut, add titles and match the picture to a soundtrack. This listing covers the classic editor.",
  ),
  mermaid: msg(
    "Mermaid Live Editor turns a short text description into a diagram. It’s especially useful for explaining software, processes and schedules in documentation. You describe how the parts relate, and Mermaid handles the layout as the diagram changes.",
  ),
  skyline: msg(
    "Skyline is an unofficial Telegram client with a private Claude panel in the message box. Chat as usual, or switch the composer to a panel that sends Claude only what you type there. Nothing from your chats reaches Claude, and nothing it writes is posted for you. Telegram is not involved in or responsible for Skyline.",
  ),
  squoosh: msg(
    "Squoosh is an image compression tool for making smaller files while keeping control over how they look. Compare an original image with the compressed result in the same view. It’s especially useful when preparing photos and graphics for a website where file size affects loading time.",
  ),
  plannotator: msg(
    "Plannotator is a Markdown editor for reviewing a plan before work begins. Read through a proposal, revise the wording and attach questions to the passages that need a decision. The Desktop tab works with one local plan.",
  ),
  worldmonitor: msg(
    "World Monitor is a live map of global news and events. It brings reporting, weather and economic data into a single dashboard so you can see where events are happening and how they relate to the surrounding region.",
  ),
  jsoncrack: msg(
    "JSON Crack is a visual explorer for structured data. It turns a long, nested file into a diagram so you can see how records fit together. Developers use it to understand responses from web services, debug configuration files and explain data structures to teammates.",
  ),
  stackedit: msg(
    "StackEdit is a browser-based writing app for Markdown, a plain-text format for writing documents with headings, links and lists. You can work on an article, project README or set of notes while seeing the formatted page beside your draft.",
  ),
  svgedit: msg(
    "SVG-Edit is a browser-based drawing app for creating icons, diagrams and illustrations. It works directly with SVG, a format that keeps artwork sharp from a small toolbar icon to a large display. Open an existing graphic or draw a new one without writing code.",
  ),
  jspaint: msg(
    "JS Paint brings the familiar feel of classic Microsoft Paint to the browser. Use it for quick sketches, pixel art and simple image edits. A small toolbox and a visible palette make it easy to start drawing with a mouse or touchscreen.",
  ),
  graphviz: msg(
    "Graphviz Online turns a list of connections into a diagram. Describe what links to what in DOT, a small text language for graphs, and Graphviz positions the shapes and draws the lines. It’s useful for exploring dependencies, organizational charts and networks that would be tedious to arrange by hand.",
  ),
  excalidraw: msg(
    "Excalidraw is an open-source whiteboard for sketching ideas together. Its hand-drawn style keeps early plans looking like drafts, so people can focus on the idea while it’s still easy to change. Use it for a workshop, a quick wireframe or a map of how a system works.",
  ),
  t3: msg(
    "{appName} brings AI coding agents, project files and Git into a single workspace. Describe a change, follow the work as it happens and review the result beside the conversation. This is an unofficial edition of the open-source app.",
  ),
  appflowy: msg(
    "AppFlowy keeps notes, documents and databases on this Mac. Get builds and opens a private edition using Xcode. Agent-Native downloads the other build tools automatically. The first build can take a while and needs several GB of free space. No account or server is required.",
  ),
  "agent-native-git": msg(
    "Build GitHub Desktop from source on your Mac. This unofficial fork opens as Agent Native Git. Ask Agent, Review since last pass and Review progress are optional mods. GitHub sign-in is unavailable. Push and pull with your own Git credentials.",
  ),
  posthog: msg(
    "PostHog shows how people use your product, with dashboards, funnels and session insights. This app builds PostHog's open-source web interface on this device and connects it to your own PostHog Cloud project, so you need a PostHog account. Customizations here change only how this window looks on this device. They never change your PostHog project, and you can turn each one off.",
  ),
  univer: msg(
    "Univer Sheets is an open-source spreadsheet with formulas, formatting, filters, sorting and comments. This app builds Univer's open-source sheet on this device and saves each finished edit on this Mac. Excel file import and export are not included. Mods you add, such as asking an agent about selected cells, change only this window and you can turn each one off.",
  ),
  mailspring: msg(
    "Mailspring is an open-source email app for Mac that keeps your mail on your computer. It syncs several accounts over IMAP, shows conversations as threads and works with keyboard shortcuts. This is an unofficial build of the open-source app that Agent-Native builds on your Mac, and its source stays on your disk.",
  ),
  dbeaver: msg(
    "DBeaver is a free, open-source database tool for browsing tables, writing SQL and moving data between systems. One window works with PostgreSQL, MySQL, SQLite and a hundred other databases. In Agent-Native it opens with its own workspace, so connections you already keep in DBeaver are not touched. Turn on the assistant command to send a selected piece of SQL, and only that, to an assistant you choose. This is an unofficial edition of the open-source app.",
  ),
  zen: msg(
    "Keep a workspace for each project in a Firefox-based browser. Open a reference beside your draft in Split View, or peek at a link with Glance without losing your place.",
  ),
  brave: msg(
    "Browse with ads and trackers blocked by default. Adjust Shields for an individual site, or ask Brave’s built-in assistant Leo to summarize a long article.",
  ),
  zed: msg(
    "Zed is a fast, native open-source code editor built in Rust with GPU-accelerated rendering, multi-buffer editing, integrated Git and terminal support. Agent-Native downloads the pinned official Apple silicon release, verifies its SHA-256 and Apple Developer ID signature, and launches Zed in its own separate window using an isolated profile so your personal Zed install and settings are never touched. Customize your isolated profile with reversible starter mods or prompt-driven edits.",
  ),
  ghostty: msg(
    "Ghostty is a fast, native macOS terminal emulator built in Zig with GPU acceleration, splits, tabs and native macOS integration. Agent-Native downloads the pinned official macOS release, verifies its SHA-256 and Apple Developer ID signature, and launches Ghostty in its own separate window using an isolated config so your personal Ghostty install and settings are never touched. Customize your isolated config with reversible starter mods or prompt-driven edits.",
  ),
  hyperframes: msg(
    "HyperFrames is a video editor for projects built with web technology. It combines footage, sound and captions with graphics made in HTML, CSS and JavaScript. That makes it especially useful for product demos, animated explainers and videos driven by changing data.",
  ),
  syncthing: msg(
    "Syncthing keeps folders in step between your own devices, with no cloud in the middle. It starts private: nothing is shared, announced or found on the network until you add a folder and a device yourself. Each Mac keeps its own copy of Syncthing's settings in an app folder. This is an unofficial edition: Agent Native runs the published Syncthing release on your Mac.",
  ),
  memos: msg(
    "Memos is an open-source notebook for quick thoughts. Write a note in a line or two, tag it with #topics, attach images and files, and find it again with search. Each Mac keeps its own private copy in a local database, so there is no server to host and no account to create elsewhere. This is an unofficial edition: Agent Native runs the published Memos release on your Mac.",
  ),
  comfyui: msg(
    "ComfyUI is an open-source editor for building image workflows by joining nodes on a canvas. Its Workflows list includes a starter that needs no model, so you can press Run right away. No models are downloaded for you. When you want to generate images from text or edit photos, add your own model files to its models folder. Your workflows and images stay in a private folder on this Mac. This is an unofficial edition: Agent Native runs the published ComfyUI source on your Mac, with a small change that lets it listen on a private connection, and keeps its name and logo unchanged.",
  ),
  "open-webui": msg(
    "Open WebUI is an open-source workspace for chatting with AI models. It starts with nothing connected: no provider, no account elsewhere and no data leaving your Mac. Add a model you run yourself or a provider you already use in its settings, and your conversations, prompts and notes stay in a private local database. Document search is not included in this edition. This is an unofficial edition: Agent Native runs the published Open WebUI release on your Mac, with its name and logo unchanged.",
  ),
  opencode: msg(
    "OpenCode is an open-source coding agent. Connect your own AI provider, point it at a project and follow its work in sessions you can review. This is an unofficial edition: Agent-Native runs the published OpenCode server and web app on your Mac.",
  ),
  "code-server": msg(
    "Code OSS is a full open-source code editor powered by coder/code-server, running directly in an Agent-Native tab with its file tree, terminal, Git tools and Open VSX extensions. It keeps its own private profile, opens only the project folder you explicitly choose, and never connects to Microsoft's Marketplace or accounts. Optional reversible mods let you copy selections for a local assistant or focus the workbench. This is an unofficial local edition and is not affiliated with Microsoft or Coder.",
  ),
  openclaw: msg(
    "OpenClaw is an open-source AI agent gateway and Control UI. Chat with agents, inspect tool runs and manage local sessions inside a private folder on this Mac, with channels, cron jobs and discovery kept off until you opt in. This is an unofficial edition: Agent Native runs the published OpenClaw release on your Mac.",
  ),
  orca: msg(
    "Orca is a desktop workspace for running several coding agents in parallel. Give each task its own branch, terminal and conversation, then move between them to check progress. It’s useful when you want to keep building a feature while another agent investigates a bug.",
  ),
  "mail-2": msg(
    "Mail is an email workspace for reading conversations, replying and following up. It brings messages that need attention to the front of a busy inbox and keeps replies together with their history. You can work through a queue with the keyboard or jump straight to a particular conversation.",
  ),
  "calendar-2": msg(
    "Calendar brings your schedule, meeting invitations and bookable hours into one place. See how your week fits together, find time with colleagues and let guests choose an available slot. Connect Google Calendar to keep changes in sync with your existing schedule.",
  ),
  "content-2": msg(
    "Docs is a shared workspace for writing documents, building a team wiki and tracking projects. Start with a private note and turn it into a page your team can discuss. Organize related pages together or use a collection when you need to compare many items at once.",
  ),
  "slack-2": msg(
    "Team Chat brings Slack channels, direct messages and threads into one workspace. You can catch up on what needs attention across several conversations and reply with the original discussion in view. Read status and reactions stay connected to Slack.",
  ),
  "merge-2": msg(
    "Merge is a code review inbox for GitHub pull requests. It brings review requests, conversations, file changes and automated checks together across repositories. Start with the work that needs a decision, then follow the discussion down to the exact lines of code.",
  ),
  clips: msg(
    "Clips is a screen recorder for sharing walkthroughs, demos and feedback. Record what’s happening on screen as you explain it, then give teammates a link they can watch on their own time. A searchable transcript makes it easy to find a moment without replaying the entire video.",
  ),
  design: msg(
    "Build apps on an infinite canvas in Agent-Native Studio. Start with a prompt, a visual reference or an HTML page. Compare ideas side by side, then refine your app on the canvas or in chat.",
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
  inbox: msg(
    "Open the inbox beside Settings in the {appName} sidebar. Choose Answer to jump to a question in its original chat. After you reply, the approval stays in your inbox until you handle it.",
  ),
  sidebar: msg(
    "Look below Search in the {appName} sidebar for chats waiting on you. Choose a row to jump to the question or approval in its original thread.",
  ),
  rows: msg(
    "Fit the thread title and time on one line in the {appName} sidebar. Pins, status and approvals stay visible. Project and computer names are hidden.",
  ),
  titles: msg(
    "When threads in different projects share a title, {appName} shows the project name beside each matching title in card view. Unique titles stay as they are.",
  ),
  stay: msg(
    "Keep threads in the main sidebar list while agents work or wait for approval. Check the status on each row without following it into a separate Working section.",
  ),
  corners: msg(
    "Give buttons and inputs tighter corners across {appName}. The shared corner radius changes from 0.5 rem to 0.25 rem, including controls in the sidebar and toolbar.",
  ),
  scrollbar: msg(
    "Make the scrollbars in {appName} ten pixels wide. The wider handle gives you more room to grab it with a pointer in long threads and lists.",
  ),
};
// One line for rows, featured cards and detail headers. `descriptions` keeps the longer text.
const summaries: Readonly<Record<string, string>> = {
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
  "openpencil-comments": msg("Mention @Claude in OpenPencil comments."),
};
export function summaryFor(id: string) {
  const value = summaries[id];
  return typeof value === "string" ? m(value) : undefined;
}
export function descriptionFor(id: string) {
  const value = descriptions[id];
  return typeof value === "string" ? m(value, { appName: T3_APP_NAME }) : undefined;
}
