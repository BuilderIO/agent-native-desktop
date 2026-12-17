// @effect-diagnostics nodeBuiltinImport:off -- Builds paths inside the app's private profile folder.
import * as NodePath from "node:path";
import type { LocalWebManifest } from "../LocalWebManifest.ts";

const version = "26.11.3";
const base = `https://github.com/usememos/memos/releases/download/${version}`;

// Alt+J puts today's journal tag at the end of the open note editor. It adds to the page and
// never touches stored notes, so turning it off leaves every note as it was.
export const journalScript = `(() => {
  const pad = (value) => String(value).padStart(2, "0");
  const tag = () => {
    const now = new Date();
    return "#journal/" + now.getFullYear() + "-" + pad(now.getMonth() + 1) + "-" + pad(now.getDate());
  };
  const usable = (field) =>
    field.offsetParent !== null &&
    (field.isContentEditable || (!field.disabled && !field.readOnly));
  // Memos writes notes in a rich text box; a plain textarea is its raw text mode.
  const editors = 'textarea, [role="textbox"][contenteditable="true"]';
  const editor = () => {
    const focused = document.activeElement?.closest(editors);
    if (focused && usable(focused)) return focused;
    return Array.from(document.querySelectorAll(editors)).find(usable);
  };
  const write = (field, value) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
  // Text outside code blocks: a tag written inside code is plain code to Memos, not a tag.
  const prose = (field) => {
    const copy = field.cloneNode(true);
    copy.querySelectorAll("pre, .mbe-code-bar").forEach((node) => node.remove());
    return copy.textContent;
  };
  const inCode = (node) => Boolean(node && (node.nodeType === 1 ? node : node.parentElement)?.closest("pre"));
  const toEnd = (field) => {
    let end = field;
    while (end.lastElementChild && end.lastElementChild.tagName !== "BR") end = end.lastElementChild;
    const selection = getSelection();
    selection.selectAllChildren(end);
    selection.collapseToEnd();
  };
  // The editor learns about a moved caret on the next selection change, so act after it has.
  const later = (action) => setTimeout(action, 30);
  const caretIn = (field) => {
    const caret = getSelection();
    const inside = caret.rangeCount && caret.isCollapsed && field.contains(caret.anchorNode) && field.contains(document.activeElement);
    return inside ? caret : null;
  };
  const insert = (field, today) => {
    const caret = caretIn(field);
    if (!field.isConnected || !caret || inCode(caret.anchorNode) || prose(field).includes(today)) return;
    const node = caret.anchorNode.nodeType === 1 ? caret.anchorNode : caret.anchorNode.parentElement;
    const gap = /\\S$/.test((node.closest(".mbe-block") ?? field).textContent) ? " " : "";
    document.execCommand("insertText", false, gap + today + " ");
  };
  // Typed through the browser's editing commands, so the editor keeps its own state and undo.
  const append = (field, today) => {
    if (!field.contains(document.activeElement)) field.focus();
    if (prose(field).includes(today)) return;
    toEnd(field);
    later(() => {
      const caret = caretIn(field);
      if (!caret) return;
      if (!inCode(caret.anchorNode)) return insert(field, today);
      // A note ending in a code block gets its own paragraph, as Down at the block's end makes, so the code stays as written.
      const code = (caret.anchorNode.nodeType === 1 ? caret.anchorNode : caret.anchorNode.parentElement).closest("pre");
      code.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", bubbles: true, cancelable: true }));
      later(() => {
        toEnd(field);
        later(() => insert(field, today));
      });
    });
  };
  document.addEventListener("keydown", (event) => {
    if (event.code !== "KeyJ" || !event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const field = editor();
    if (!field) return;
    event.preventDefault();
    const today = tag();
    if (field.isContentEditable) return append(field, today);
    if (!field.value.includes(today)) write(field, (field.value ? field.value.replace(/\\s*$/, "\\n") : "") + today + " ");
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  });
})();
`;

// Memos sizes everything in rem, so one root size scales the whole page without relying on its markup.
export const largerTextStyle = "html { font-size: 112.5%; }\n";

// Official usememos/memos release assets, pinned by archive and by binary. The release ships
// no Apple signature of its own, so these digests are the whole trust anchor.
export const memos: LocalWebManifest = {
  id: "memos",
  name: "Memos",
  version,
  repo: "https://github.com/usememos/memos",
  license: "MIT",
  release: {
    arm64: {
      url: `${base}/memos_${version}_darwin_arm64.tar.gz`,
      bytes: 25_127_782,
      sha256: "bfb9a69d71b109bac9d5f4f5240dfe3610ddf35fff02f8fdcceceb0ddaf4d458",
      extract: ["memos"],
      entry: "memos",
      entrySha256: "246cbf522c7fd6d4c33d34c33e91f911a94ef051b9e6c6f3ec1490a507d71fc1",
    },
    x64: {
      url: `${base}/memos_${version}_darwin_amd64.tar.gz`,
      bytes: 26_566_004,
      sha256: "086612418537586ee8cecab1f3c162a4c2d6c889b5b9fbfbc0ab780a060fb53d",
      extract: ["memos"],
      entry: "memos",
      entrySha256: "b24e9a4efeaf66dfc01dadd6ca53190e741deb3d6414f1019e7a980441a11f04",
    },
  },
  run: {
    // Memos listens on the private socket only and keeps every note in one SQLite file under data/.
    // Its configuration folder is private and never applied, so no global setting is read.
    args: ({ socket, profile }) => [
      "--unix-sock",
      socket,
      "--data",
      NodePath.join(profile, "data"),
      "--driver",
      "sqlite",
      "--config-dir",
      NodePath.join(profile, "config"),
      "--config-apply",
      "off",
      "--trusted-proxies",
      "none",
      "--log-level",
      "error",
    ],
    folders: ["data", "config"],
    ready: "/healthz",
  },
  assistant: {
    actions: [
      { id: "summarize", label: "Summarize with assistant" },
      { id: "action-items", label: "Find action items with assistant" },
    ],
  },
  promptHint:
    "Memos is a note app. Notes are cards in a feed with a composer on top and a sidebar of search, tags and filters. Class names change between releases, so prefer tags, roles, aria labels and attributes. Notes are Markdown text and tags start with #.",
  mods: [
    {
      id: "journal-shortcut",
      name: "Journal shortcut",
      description: "Press Option J in a note to add today's journal tag.",
      script: journalScript,
    },
    {
      id: "larger-text",
      name: "Larger text",
      description: "Scale notes, menus and spacing up about 12 percent.",
      style: largerTextStyle,
    },
  ],
};
