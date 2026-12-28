import { jspaintRelease } from "@agent-native/shell/jspaintSource";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { hasSource } from "./sourceClient";

export const openApps: readonly ArtcraftApp[] = [
  {
    id: "super-productivity",
    name: "Super Productivity",
    get summary() {
      return m(msg("Plan tasks, block out time and track what you finish."));
    },
    get category() {
      return m(msg("Productivity"));
    },
    url: "",
    source: "https://github.com/super-productivity/super-productivity",
  },
  {
    id: "pixelorama",
    name: "Pixelorama",
    get summary() {
      return m(msg("Draw pixel art and animate sprites one frame at a time."));
    },
    get category() {
      return m(msg("Drawing"));
    },
    url: "https://www.oramainteractive.com/Pixelorama/",
    source: "https://github.com/Orama-Interactive/Pixelorama",
  },
  {
    id: "readest",
    name: "Readest",
    get summary() {
      return m(msg("Read ebooks, highlight passages and take notes."));
    },
    get category() {
      return m(msg("Reading"));
    },
    url: "https://web.readest.com/",
    source: "https://github.com/readest/readest",
  },
  {
    id: "marimo",
    name: "marimo",
    get summary() {
      return m(msg("Explore data in a reactive Python notebook."));
    },
    get category() {
      return m(msg("Developer tools"));
    },
    url: "https://marimo.app/",
    source: "https://github.com/marimo-team/marimo",
  },
  {
    id: "drawdb",
    name: "drawDB",
    get summary() {
      return m(msg("Model database tables and generate SQL from a diagram."));
    },
    get category() {
      return m(msg("Developer tools"));
    },
    url: "https://www.drawdb.app/editor",
    source: "https://github.com/drawdb-io/drawdb",
  },
  {
    id: "sculta",
    name: "Sculta",
    get summary() {
      return m(msg("Model 3D parts for web and printing, then export .glb, .stl or .step."));
    },
    get category() {
      return m(msg({ context: "application category" })`3D`);
    },
    url: "https://sculta.org/",
    source: "https://github.com/wrong-nebula/sculta",
  },
  {
    id: "markmap",
    name: "Markmap",
    get summary() {
      return m(msg("Turn Markdown outlines into interactive mind maps."));
    },
    get category() {
      return m(msg({ context: "application category" })`Diagrams`);
    },
    url: "https://markmap.js.org/editor",
    source: "https://github.com/markmap/markmap",
  },
  {
    id: "opencut",
    name: "OpenCut Classic",
    get summary() {
      return m(msg("Trim clips and arrange video, audio and titles on a timeline."));
    },
    get category() {
      return m(msg({ context: "application category" })`Video`);
    },
    url: "https://opencut.app/projects",
    source: "https://github.com/OpenCut-app/opencut-classic",
  },
  {
    id: "mermaid",
    name: "Mermaid Live Editor",
    get summary() {
      return m(msg("Turn text into flowcharts and sequence diagrams."));
    },
    get category() {
      return m(msg({ context: "application category" })`Diagrams`);
    },
    url: "https://mermaid.live/edit",
    source: "https://github.com/mermaid-js/mermaid-live-editor",
  },
  {
    id: "squoosh",
    name: "Squoosh",
    get summary() {
      return m(msg("Compress images and compare quality side by side."));
    },
    get category() {
      return m(msg({ context: "application category" })`Photography`);
    },
    url: "https://squoosh.app/",
    source: "https://github.com/GoogleChromeLabs/squoosh",
  },
  {
    id: "worldmonitor",
    name: "World Monitor",
    get summary() {
      return m(msg("Explore the public news dashboard. Settings reset on close."));
    },
    get category() {
      return m(msg({ context: "application category" })`Data`);
    },
    url: "https://www.worldmonitor.app/dashboard",
    source: "https://github.com/koala73/worldmonitor",
  },
  {
    id: "jsoncrack",
    name: "JSON Crack",
    get summary() {
      return m(msg("Explore JSON as an interactive graph."));
    },
    get category() {
      return m(msg({ context: "application category" })`Data`);
    },
    url: "https://jsoncrack.com/editor",
    source: "https://github.com/AykutSarac/jsoncrack.com",
  },
  {
    id: "stackedit",
    name: "StackEdit",
    get summary() {
      return m(msg("Write Markdown with a live preview."));
    },
    get category() {
      return m(msg({ context: "application category" })`Writing`);
    },
    url: "https://stackedit.io/app#",
    source: "https://github.com/benweet/stackedit",
  },
  {
    id: "svgedit",
    name: "SVG-Edit",
    get summary() {
      return m(msg("Draw vector icons and edit SVG files."));
    },
    get category() {
      return m(msg({ context: "application category" })`Drawing`);
    },
    url: "https://svgedit.netlify.app/",
    source: "https://github.com/SVG-Edit/svgedit",
  },
  {
    id: "jspaint",
    name: "JS Paint",
    get summary() {
      return m(msg("Paint with pixel brushes and a classic toolbox."));
    },
    get category() {
      return m(msg({ context: "application category" })`Drawing`);
    },
    url: hasSource && !jspaintRelease ? "" : "https://jspaint.app/",
    source: "https://github.com/1j01/jspaint",
    ...(jspaintRelease ? { web: jspaintRelease } : {}),
  },
  {
    id: "graphviz",
    name: "Graphviz Online",
    get summary() {
      return m(msg("Render DOT graphs and export diagrams."));
    },
    get category() {
      return m(msg({ context: "application category" })`Diagrams`);
    },
    url: "https://dreampuf.github.io/GraphvizOnline/",
    source: "https://github.com/dreampuf/GraphvizOnline",
  },
  {
    id: "chartdb",
    name: "ChartDB",
    get summary() {
      return m(msg("Design database diagrams from SQL and export schemas locally."));
    },
    alternative: "dbdiagram.io",
    get category() {
      return m(msg({ context: "application category" })`Diagrams`);
    },
    url: "https://chartdb.io",
    source: "https://github.com/chartdb/chartdb",
  },
  {
    id: "mazanoke",
    name: "MAZANOKE",
    get summary() {
      return m(msg("Shrink and convert images offline right on your Mac."));
    },
    alternative: "TinyPNG",
    get category() {
      return m(msg({ context: "application category" })`Photography`);
    },
    url: "https://mazanoke.com/",
    source: "https://github.com/civilblur/mazanoke",
  },
];
