import type { LocalWebManifest } from "../LocalWebManifest.ts";
import { graphvizMods } from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/graphvizMods.ts";

const commit = "ecaf161aade6111e60f49abf03a5442a6f6beec5";
const folder = `GraphvizOnline-${commit}`;

const release = {
  url: `https://codeload.github.com/dreampuf/GraphvizOnline/tar.gz/${commit}`,
  bytes: 2_465_725,
  sha256: "2d22fc4c91611566e49dd3397d1279616d26641a2dda4397f300503bd14897a3",
  extract: [folder],
  entry: `${folder}/index.html`,
  entrySha256: "e28c1770de96de0acf5389dda946624d76c5e353f3541dd18536edd7776fd2ac",
} as const;

export const GRAPHVIZ_DRAFT_STORAGE_KEY = "agent-native:graphviz:dot";
export const GRAPHVIZ_ENGINE_STORAGE_KEY = "agent-native:graphviz:engine";
export const GRAPHVIZ_FORMAT_STORAGE_KEY = "agent-native:graphviz:format";

// Upstream GraphvizOnline stores edits only in the URL hash, which Desktop discards on reopen.
// Keep the current DOT source, engine, and format in the app's private localStorage so edits
// survive reload and quit, and warn via show_error + beforeunload if storage is full/disabled.
export const graphvizPersistScript = `(() => {
  if (window.__anGraphvizPersistInstalled) return;
  window.__anGraphvizPersistInstalled = true;
  const DOT_KEY = ${JSON.stringify(GRAPHVIZ_DRAFT_STORAGE_KEY)};
  const ENGINE_KEY = ${JSON.stringify(GRAPHVIZ_ENGINE_STORAGE_KEY)};
  const FORMAT_KEY = ${JSON.stringify(GRAPHVIZ_FORMAT_STORAGE_KEY)};

  let attempts = 0;
  function attach() {
    const app = globalThis.GraphvizOnline;
    const editor = app?.editor;
    if (!editor) return false;
    const session = typeof editor.getSession === "function" ? editor.getSession() : editor.session;
    const engineEl = document.querySelector("#engine select");
    const formatEl = document.querySelector("#format select");
    let restoring = false;
    let storageFailed = false;

    const readDot = () => {
      const doc = session && typeof session.getDocument === "function" ? session.getDocument() : null;
      if (doc && typeof doc.getValue === "function") return doc.getValue();
      return typeof editor.getValue === "function" ? editor.getValue() : "";
    };

    const save = () => {
      if (restoring) return;
      try {
        window.localStorage.setItem(DOT_KEY, readDot());
        if (engineEl && engineEl.value) window.localStorage.setItem(ENGINE_KEY, engineEl.value);
        if (formatEl && formatEl.value) window.localStorage.setItem(FORMAT_KEY, formatEl.value);
        storageFailed = false;
      } catch {
        storageFailed = true;
        if (typeof app.show_error === "function") {
          app.show_error({
            message: "Could not save this graph locally: browser storage is full or unavailable.",
          });
        }
      }
    };

    const hasExplicitUrlGraph = () => {
      if (window.location.hash && window.location.hash.length > 1) return true;
      const params = new URLSearchParams(window.location.search.replace(/^\\?/, ""));
      return params.has("compressed") || params.has("url") || params.has("raw");
    };

    const selectOption = (el, value) => {
      if (!el || !value || el.value === value) return false;
      const options = el.options ? Array.from(el.options) : [];
      if (!options.some((opt) => opt.value === value)) return false;
      el.value = value;
      return true;
    };

    if (!hasExplicitUrlGraph()) {
      let savedDot = null;
      let savedEngine = null;
      let savedFormat = null;
      try {
        savedDot = window.localStorage.getItem(DOT_KEY);
        savedEngine = window.localStorage.getItem(ENGINE_KEY);
        savedFormat = window.localStorage.getItem(FORMAT_KEY);
      } catch {
        // Storage unavailable; keep default graph.
      }
      restoring = true;
      try {
        const engineChanged = selectOption(engineEl, savedEngine);
        const formatChanged = selectOption(formatEl, savedFormat);
        if (savedDot !== null && savedDot !== readDot()) {
          if (session && typeof session.setValueAndRenderGraphImmediately === "function") {
            session.setValueAndRenderGraphImmediately(savedDot);
          } else if (typeof editor.setValue === "function") {
            editor.setValue(savedDot, -1);
          }
        } else if (engineChanged && engineEl) {
          engineEl.dispatchEvent(new Event("change"));
        } else if (formatChanged && formatEl) {
          formatEl.dispatchEvent(new Event("change"));
        }
      } finally {
        restoring = false;
      }
    }

    if (session && typeof session.on === "function") session.on("change", save);
    engineEl?.addEventListener("change", save);
    formatEl?.addEventListener("change", save);
    window.addEventListener("pagehide", save);
    window.addEventListener("beforeunload", (event) => {
      save();
      if (storageFailed) {
        event.preventDefault();
        event.returnValue = "";
      }
    });
    return true;
  }

  if (!attach()) {
    const timer = setInterval(() => {
      attempts += 1;
      if (attach() || attempts >= 200) clearInterval(timer);
    }, 50);
  }
})();
`;

export const graphviz: LocalWebManifest = {
  id: "graphviz",
  name: "Graphviz Online",
  version: "2026.12.18",
  repo: "https://github.com/dreampuf/GraphvizOnline",
  license: "MIT",
  release: {
    arm64: release,
    x64: release,
  },
  staticSite: {
    root: folder,
  },
  run: {
    args: () => [],
    ready: "/index.html",
    startPath: () => "/index.html",
  },
  guest: {
    blobUrls: true,
  },
  pageFix: graphvizPersistScript,
  mods: graphvizMods,
  promptHint:
    "Graphviz Online renders DOT source from Ace editor (#editor) into an SVG inside #review with g.node and g.edge elements carrying node/edge IDs in <title>.",
};
