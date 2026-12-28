import type { LocalWebManifest } from "../LocalWebManifest.ts";
import { graphvizMods } from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/graphvizMods.ts";

declare const __GRAPHVIZ_LZ_STRING__: string;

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
export const GRAPHVIZ_SHARED_STORAGE_KEY = "agent-native:graphviz:shared";
export const GRAPHVIZ_STORAGE_WARNING_ATTR = "data-an-graphviz-storage-warning";

// Upstream GraphvizOnline stores edits only in the URL hash after a 1.5 s render delay, and
// Desktop discards the URL hash on reopen. Persist real user edits in localStorage (keeping shared
// links in their own slot), stamp history.pushState with owner/link/saved status for reloads, show
// one persistent banner when storage fails, and veto beforeunload for Desktop's shared unload rule.
export const graphvizPersistScript = `(() => {
  if (window.__anGraphvizPersistInstalled) return;
  window.__anGraphvizPersistInstalled = true;
  ${typeof __GRAPHVIZ_LZ_STRING__ === "string" ? __GRAPHVIZ_LZ_STRING__ : ""}
  if (typeof LZString !== "undefined") globalThis.LZString = LZString;
  const DOT_KEY = ${JSON.stringify(GRAPHVIZ_DRAFT_STORAGE_KEY)};
  const ENGINE_KEY = ${JSON.stringify(GRAPHVIZ_ENGINE_STORAGE_KEY)};
  const FORMAT_KEY = ${JSON.stringify(GRAPHVIZ_FORMAT_STORAGE_KEY)};
  const SHARED_KEY = ${JSON.stringify(GRAPHVIZ_SHARED_STORAGE_KEY)};
  const WARNING_ATTR = ${JSON.stringify(GRAPHVIZ_STORAGE_WARNING_ATTR)};

  const params = new URLSearchParams((window.location.search || "").replace(/^\\?/, ""));
  const hasQueryGraph = params.has("compressed") || params.has("url") || params.has("raw");
  const initialHash = window.location.hash || "";
  const initialState =
    window.history?.state && typeof window.history.state === "object"
      ? window.history.state
      : null;

  let owner = "own";
  let linkIdentity = "";
  let restoredFromSaved = true;
  if (typeof window.__anGraphvizOpenedBare !== "boolean") {
    window.__anGraphvizOpenedBare = !hasQueryGraph && initialHash.length <= 1;
  }
  const unstampedOwnPush = Boolean(
    initialState &&
      initialState.anOwner === undefined &&
      typeof initialState.content === "string" &&
      initialHash === "#" + initialState.content &&
      !hasQueryGraph,
  );
  if (initialState?.anOwner === "shared") {
    owner = "shared";
    linkIdentity =
      typeof initialState.anLink === "string"
        ? initialState.anLink
        : (window.location.search || "") + initialHash;
    restoredFromSaved = initialState.anSaved !== false;
  } else if (initialState?.anOwner === "own") {
    owner = "own";
    restoredFromSaved = initialState.anSaved !== false;
  } else if (unstampedOwnPush) {
    // Safety net: an unstamped pushState({ content }) matching the hash must not flip own work to shared.
    owner = "own";
    restoredFromSaved = true;
  } else if (hasQueryGraph || initialHash.length > 1) {
    owner = "shared";
    linkIdentity = (window.location.search || "") + initialHash;
    restoredFromSaved = true;
  }

  let storageFailed = false;
  if (window.history && typeof window.history.pushState === "function") {
    const origPushState = window.history.pushState.bind(window.history);
    window.history.pushState = (state, unused, url) => {
      const base = state && typeof state === "object" ? state : {};
      return origPushState(
        { ...base, anOwner: owner, anLink: linkIdentity, anSaved: !storageFailed },
        unused,
        url,
      );
    };
  }

  const syncHistorySaved = () => {
    if (!window.history || typeof window.history.replaceState !== "function") return;
    const current = window.history.state;
    if (!current || typeof current !== "object" || !current.anOwner) return;
    try {
      window.history.replaceState(
        { ...current, anOwner: owner, anLink: linkIdentity, anSaved: !storageFailed },
        "",
      );
    } catch {
      // Ignore history state update errors.
    }
  };

  let attached = false;
  function attach() {
    if (attached) return true;
    const app = globalThis.GraphvizOnline;
    const editor = app?.editor;
    if (!editor) return false;
    const rootClasses = document.documentElement?.classList;
    if (rootClasses && typeof rootClasses.contains === "function" && !rootClasses.contains("ready")) {
      return false;
    }
    attached = true;

    const session = typeof editor.getSession === "function" ? editor.getSession() : editor.session;
    const engineEl = document.querySelector("#engine select");
    const formatEl = document.querySelector("#format select");
    let restoring = false;
    let programmaticDepth = 0;
    let hasUserEdit = false;

    const wrapProgrammatic = (obj, method) => {
      if (!obj || typeof obj[method] !== "function") return;
      const orig = obj[method];
      obj[method] = function (...args) {
        programmaticDepth += 1;
        try {
          return orig.apply(this, args);
        } finally {
          programmaticDepth -= 1;
        }
      };
    };
    wrapProgrammatic(session, "setValue");
    wrapProgrammatic(session, "setValueAndRenderGraphImmediately");
    wrapProgrammatic(editor, "setValue");

    const readDot = () => {
      const doc = session && typeof session.getDocument === "function" ? session.getDocument() : null;
      if (doc && typeof doc.getValue === "function") return doc.getValue();
      return typeof editor.getValue === "function" ? editor.getValue() : "";
    };

    // Upstream sends the private gateway URL and diagram to a URL shortener.
    // Build the public viewer's compressed URL locally, using only the current graph.
    const shareUrl = document.querySelector("#shareurl");
    if (shareUrl && globalThis.LZString) {
      // The upstream toolbar clips both Share and the link in a split pane.
      const toolbar = document.querySelector("#options");
      if (toolbar) toolbar.style.flexWrap = "wrap";
      shareUrl.style.minWidth = "0";
      document.querySelector("#share")?.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopImmediatePropagation();
        const url = new URL("https://dreampuf.github.io/GraphvizOnline/");
        if (engineEl?.value) url.searchParams.set("engine", engineEl.value);
        if (formatEl?.value) url.searchParams.set("format", formatEl.value);
        url.searchParams.set("compressed", globalThis.LZString.compressToEncodedURIComponent(readDot()));
        shareUrl.value = url.href;
        shareUrl.style.display = "inline";
        shareUrl.select();
      }, true);
    }

    const showStorageWarning = () => {
      if (!document.body || typeof document.createElement !== "function") return;
      if (document.querySelector(\`[\${WARNING_ATTR}]\`)) return;
      const banner = document.createElement("div");
      banner.setAttribute(WARNING_ATTR, "true");
      banner.setAttribute("role", "alert");
      banner.textContent =
        "Could not save this graph locally: browser storage is full or unavailable. Free space or copy your DOT source before closing.";
      banner.style.cssText =
        "position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:2147483647;max-width:90%;padding:8px 14px;border-radius:8px;background:#262626;color:#fff;font:13px system-ui;box-shadow:0 4px 16px #0006";
      document.body.appendChild(banner);
    };

    const clearStorageWarning = () => {
      const existing = document.querySelector(\`[\${WARNING_ATTR}]\`);
      existing?.remove();
    };

    const writeCurrent = () => {
      try {
        if (owner === "shared") {
          window.localStorage.setItem(
            SHARED_KEY,
            JSON.stringify({
              link: linkIdentity,
              dot: readDot(),
              engine: engineEl?.value || "",
              format: formatEl?.value || "",
            }),
          );
        } else {
          window.localStorage.setItem(DOT_KEY, readDot());
          if (engineEl && engineEl.value) window.localStorage.setItem(ENGINE_KEY, engineEl.value);
          if (formatEl && formatEl.value) window.localStorage.setItem(FORMAT_KEY, formatEl.value);
        }
        storageFailed = false;
        clearStorageWarning();
        syncHistorySaved();
      } catch {
        storageFailed = true;
        showStorageWarning();
        syncHistorySaved();
      }
    };

    const save = () => {
      if (restoring || !hasUserEdit) return;
      writeCurrent();
    };

    const selectOption = (el, value) => {
      if (!el || !value || el.value === value) return false;
      const options = el.options ? Array.from(el.options) : [];
      if (!options.some((opt) => opt.value === value)) return false;
      el.value = value;
      return true;
    };

    const restoreValues = (savedDot, savedEngine, savedFormat) => {
      restoring = true;
      try {
        const engineChanged = selectOption(engineEl, savedEngine);
        const formatChanged = selectOption(formatEl, savedFormat);
        if (savedDot !== null && savedDot !== undefined && savedDot !== readDot()) {
          if (session && typeof session.setValueAndRenderGraphImmediately === "function") {
            session.setValueAndRenderGraphImmediately(savedDot);
          } else if (typeof editor.setValue === "function") {
            editor.setValue(savedDot, -1);
          }
        } else {
          if (engineChanged && engineEl) engineEl.dispatchEvent(new Event("change"));
          if (formatChanged && formatEl) formatEl.dispatchEvent(new Event("change"));
        }
      } finally {
        restoring = false;
      }
    };

    if (!restoredFromSaved) {
      // Previous write failed (storage full): keep the newer hash rendered in the editor and retry saving it.
      hasUserEdit = true;
      writeCurrent();
    } else if (owner === "own") {
      let savedDot = null;
      let savedEngine = null;
      let savedFormat = null;
      try {
        savedDot = window.localStorage.getItem(DOT_KEY);
        savedEngine = window.localStorage.getItem(ENGINE_KEY);
        savedFormat = window.localStorage.getItem(FORMAT_KEY);
      } catch {
        // Storage unavailable; keep current graph.
      }
      restoreValues(savedDot, savedEngine, savedFormat);
    } else {
      let shared = null;
      try {
        const raw = window.localStorage.getItem(SHARED_KEY);
        if (raw) shared = JSON.parse(raw);
      } catch {
        shared = null;
      }
      if (shared && typeof shared === "object" && shared.link === linkIdentity) {
        restoreValues(
          typeof shared.dot === "string" ? shared.dot : null,
          typeof shared.engine === "string" ? shared.engine : null,
          typeof shared.format === "string" ? shared.format : null,
        );
      }
    }

    const onUserEdit = () => {
      if (restoring || programmaticDepth > 0) return;
      hasUserEdit = true;
      save();
    };
    const onOptionChange = () => {
      if (restoring) return;
      hasUserEdit = true;
      save();
    };

    if (session && typeof session.on === "function") session.on("change", onUserEdit);
    engineEl?.addEventListener("change", onOptionChange);
    formatEl?.addEventListener("change", onOptionChange);
    window.addEventListener("pagehide", () => {
      if (hasUserEdit) save();
    });
    window.addEventListener("beforeunload", (event) => {
      if (hasUserEdit) save();
      if (storageFailed) {
        event.preventDefault();
        event.returnValue = "";
      }
    });
    return true;
  }

  if (!attach()) {
    let observer = null;
    const stop = () => {
      clearInterval(timer);
      observer?.disconnect();
    };
    const tryAttach = () => {
      if (attach()) stop();
    };
    const timer = setInterval(tryAttach, 50);
    if (typeof MutationObserver === "function" && document.documentElement) {
      observer = new MutationObserver(tryAttach);
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    }
    window.addEventListener("DOMContentLoaded", tryAttach, { once: true });
    window.addEventListener("load", tryAttach, { once: true });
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
    imageDataExtensions: ["png", "svg"],
  },
  pageFix: graphvizPersistScript,
  pageFixEarly: true,
  mods: graphvizMods,
  promptHint:
    "Graphviz Online renders DOT source from Ace editor (#editor) into an SVG inside #review with g.node and g.edge elements carrying node/edge IDs in <title>.",
};
