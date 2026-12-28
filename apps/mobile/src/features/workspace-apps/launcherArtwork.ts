import posthog from "../../../assets/launcher/posthog.png";
import browser from "../../../assets/launcher/browser.png";
import artworldmonitor from "../../../assets/launcher/worldmonitor.png";
import artteamchat from "../../../assets/launcher/team-chat.png";
import arttasks from "../../../assets/launcher/tasks.png";
import artt3 from "../../../../../assets/prod/t3-black-web-apple-touch-180.png";
import artsvgedit from "../../../assets/launcher/svgedit.png";
import artstackedit from "../../../assets/launcher/stackedit.png";
import artsquoosh from "../../../assets/launcher/squoosh.png";
import artmemos from "../../../assets/launcher/memos.png";
import artopenclaw from "../../../assets/launcher/openclaw.png";
import artsyncthing from "../../../assets/launcher/syncthing.png";
import artopenwebui from "../../../assets/launcher/open-webui.png";
import artcomfyui from "../../../assets/launcher/comfyui.png";
import artopencode from "../../../assets/launcher/opencode.png";
import artopendesign from "../../../assets/launcher/opendesign.png";
import artopenpencil from "../../../assets/launcher/openpencil.png";
import artopenslide from "../../../assets/launcher/openslide.png";
import artplannotator from "../../../assets/launcher/plannotator.png";
import artpresenton from "../../../assets/launcher/presenton.png";
import artopencut from "../../../assets/launcher/opencut.png";
import artmermaid from "../../../assets/launcher/mermaid.png";
import artmerge from "../../../assets/launcher/merge.png";
import artmeetings from "../../../assets/launcher/meetings.png";
import artmarkmap from "../../../assets/launcher/markmap.png";
import artmail from "../../../assets/launcher/mail.png";
import artjsoncrack from "../../../assets/launcher/jsoncrack.png";
import arthyperframes from "../../../assets/launcher/hyperframes.png";
import artopendaw from "../../../assets/launcher/opendaw.png";
import artgraphviz from "../../../assets/launcher/graphviz.png";
import artforms from "../../../assets/launcher/forms.png";
import artdocs from "../../../assets/launcher/docs.png";
import artdictation from "../../../assets/launcher/dictation.png";
import artdesign from "../../../assets/launcher/design.png";
import artdecks from "../../../assets/launcher/decks.png";
import artclips from "../../../assets/launcher/clips.png";
import artcalendar from "../../../assets/launcher/calendar.png";
import artbrain from "../../../assets/launcher/brain.png";
import artappflowy from "../../../assets/launcher/appflowy.png";
import artblender from "../../../assets/launcher/blender.png";
import artcodeserver from "../../../assets/launcher/code-server.png";
import artdbeaver from "../../../assets/launcher/dbeaver.png";
import artghostty from "../../../assets/launcher/ghostty.png";
import artzen from "../../../assets/launcher/zen.png";
import artbrave from "../../../assets/launcher/brave.png";
import artzed from "../../../assets/launcher/zed.png";
import artmusescore from "../../../assets/launcher/musescore.png";
import arthelio from "../../../assets/launcher/helio.png";
import artaudacity from "../../../assets/launcher/audacity.png";
import artmixxx from "../../../assets/launcher/mixxx.png";
import artanalytics from "../../../assets/launcher/analytics.png";
import anicraft from "../../../assets/launcher/anicraft.png";
import cadcraft from "../../../assets/launcher/cadcraft.png";
import deckcraft from "../../../assets/launcher/deckcraft.png";
import designcraft from "../../../assets/launcher/designcraft.png";
import effectcraft from "../../../assets/launcher/effectcraft.png";
import excalidraw from "../../../assets/launcher/excalidraw.png";
import figcraft from "../../../assets/launcher/figcraft.png";
import filmcraft from "../../../assets/launcher/filmcraft.png";
import fontcraft from "../../../assets/launcher/fontcraft.png";
import gridcraft from "../../../assets/launcher/gridcraft.png";
import jspaint from "../../../assets/launcher/jspaint.png";
import lightcraft from "../../../assets/launcher/lightcraft.png";
import loopcraft from "../../../assets/launcher/loopcraft.png";
import mailcraft from "../../../assets/launcher/mailcraft.png";
import materialcraft from "../../../assets/launcher/materialcraft.png";
import notecraft from "../../../assets/launcher/notecraft.png";
import pdfcraft from "../../../assets/launcher/pdfcraft.png";
import photocraft from "../../../assets/launcher/photocraft.png";
import soundcraft from "../../../assets/launcher/soundcraft.png";
import solidcraft from "../../../assets/launcher/solidcraft.png";
import stencilcraft from "../../../assets/launcher/stencilcraft.png";
import texturecraft from "../../../assets/launcher/texturecraft.png";
import vectorcraft from "../../../assets/launcher/vectorcraft.png";
import wordcraft from "../../../assets/launcher/wordcraft.png";

// Workspace artwork and publisher icons. See assets/launcher/LICENSE.txt.
export const launcherArtwork: Readonly<Record<string, string | number>> = {
  "mail-2": artmail,
  browser,
  mail: artmail,
  "calendar-2": artcalendar,
  calendar: artcalendar,
  "content-2": artdocs,
  content: artdocs,
  "slack-2": artteamchat,
  "team-chat": artteamchat,
  clips: artclips,
  design: artdesign,
  "tasks-2": arttasks,
  tasks: arttasks,
  "merge-2": artmerge,
  merge: artmerge,
  "analytics-2": artanalytics,
  analytics: artanalytics,
  "meeting-notes-2": artmeetings,
  "meeting-notes": artmeetings,
  "voice-2": artdictation,
  voice: artdictation,
  "decks-2": artdecks,
  slides: artdecks,
  "brain-2": artbrain,
  brain: artbrain,
  "forms-2": artforms,
  forms: artforms,
  blender: artblender,
  appflowy: artappflowy,
  "code-server": artcodeserver,
  dbeaver: artdbeaver,
  zen: artzen,
  brave: artbrave,
  zed: artzed,
  ghostty: artghostty,
  musescore: artmusescore,
  helio: arthelio,
  audacity: artaudacity,
  mixxx: artmixxx,
  decks: artdecks,
  dictation: artdictation,
  docs: artdocs,
  graphviz: artgraphviz,
  hyperframes: arthyperframes,
  opendaw: artopendaw,
  jsoncrack: artjsoncrack,
  markmap: artmarkmap,
  meetings: artmeetings,
  mermaid: artmermaid,
  opencut: artopencut,
  memos: artmemos,
  openclaw: artopenclaw,
  syncthing: artsyncthing,
  "open-webui": artopenwebui,
  comfyui: artcomfyui,
  opencode: artopencode,
  opendesign: artopendesign,
  openpencil: artopenpencil,
  openslide: artopenslide,
  plannotator: artplannotator,
  presenton: artpresenton,
  squoosh: artsquoosh,
  stackedit: artstackedit,
  svgedit: artsvgedit,
  posthog,
  t3: artt3,
  worldmonitor: artworldmonitor,
  anicraft: anicraft,
  cadcraft: cadcraft,
  deckcraft: deckcraft,
  designcraft: designcraft,
  effectcraft: effectcraft,
  excalidraw: excalidraw,
  figcraft: figcraft,
  filmcraft: filmcraft,
  fontcraft: fontcraft,
  gridcraft: gridcraft,
  jspaint: jspaint,
  lightcraft: lightcraft,
  loopcraft: loopcraft,
  mailcraft: mailcraft,
  materialcraft: materialcraft,
  notecraft: notecraft,
  pdfcraft: pdfcraft,
  photocraft: photocraft,
  soundcraft: soundcraft,
  solidcraft: solidcraft,
  stencilcraft: stencilcraft,
  texturecraft: texturecraft,
  vectorcraft: vectorcraft,
  wordcraft: wordcraft,
};

export const workspaceGlyphArtwork: Readonly<Record<string, string | number>> = {
  posthog,
  t3: artt3,
  compass: browser,
  mail: artmail,
  calendar: artcalendar,
  file: artdocs,
  hash: artteamchat,
  video: artclips,
  palette: artdesign,
  checklist: arttasks,
  "git-pull-request": artmerge,
  "chart-bar": artanalytics,
  notes: artmeetings,
  microphone: artdictation,
  presentation: artdecks,
  brain: artbrain,
  forms: artforms,
};
