// oxlint-disable effecttsgo/node-builtin-import -- the page/runtime contract reads both files from disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { recorderHtml } from "./RecorderPage.ts";

// The document and its runtime are two files that only meet at run time (RecorderRuntime.js is inlined into the
// page as a string), so a renamed id in either one is a silent null lookup in the app and nothing fails. This
// contract pins them to each other, which is the page-side test orchestrator 11/6 asked for.
const runtime = NodeFS.readFileSync(
  NodePath.join(import.meta.dirname, "RecorderRuntime.js"),
  "utf8",
);
const withAssets = recorderHtml({
  script: "/fixture/recorder.js",
  styles: "/fixture/recorder.css",
});
const engineOnly = recorderHtml();

const idsIn = (html: string) =>
  new Set([...html.matchAll(/id="([A-Za-z0-9_-]+)"/g)].map((m) => m[1]));
const markupIds = idsIn(withAssets);
const queriedIds = new Set([
  ...[...runtime.matchAll(/\$\(\s*['"]([A-Za-z0-9_-]+)['"]\s*\)/g)].map((m) => m[1]),
  ...[...runtime.matchAll(/getElementById\(\s*['"]([A-Za-z0-9_-]+)['"]\s*\)/g)].map((m) => m[1]),
]);

describe("recorder page contract", () => {
  it("contains every element the runtime looks up", () => {
    const missing = [...queriedIds].filter((id) => !markupIds.has(id)).sort();
    expect(
      missing,
      `queried by the runtime, absent from the markup: ${missing.join(", ")}`,
    ).toEqual([]);
  });

  // A window whose hash is missing from the runtime's allowlist keeps its <main> hidden for ever, which is
  // exactly what a blank recorder window looks like (native-qa 11/3). Pin the list to the markup.
  it("unhides every window the runtime accepts, and accepts every window the markup has", () => {
    const allowlist = runtime.match(/\[((?:"[a-z]+",?\s*)+)\]\.includes\(mode\)/)?.[1];
    expect(allowlist, "the runtime has no mode allowlist").toBeDefined();
    const modes = [...allowlist!.matchAll(/"([a-z]+)"/g)].map((m) => m[1]);
    expect(modes.slice().sort()).toEqual(["bubble", "controls", "popover"]);
    for (const mode of modes) expect(markupIds, `no #${mode} window`).toContain(mode);
    const mains = [...withAssets.matchAll(/<main id="([a-z]+)"/g)].map((m) => m[1]);
    expect(mains.slice().sort()).toEqual(["bubble", "controls", "popover"]);
    expect(runtime.replace(/\s+/g, "")).toContain("surface.hidden=false");
  });

  it("keeps the three recorder windows and the engine's shared controls", () => {
    for (const id of ["popover", "controls", "bubble", "system-audio", "start", "error", "elapsed"])
      expect(markupIds, `missing #${id}`).toContain(id);
    expect(withAssets).toContain('aria-label="Recording controls"');
    expect(withAssets).toContain("Microphone is off");
  });

  // The page inlines the runtime with Function.prototype.toString, so the function must be self-contained:
  // one top-level export and no module-scope imports or declarations it could close over. If someone hoists a
  // helper out of the function, the inlined copy in the real page loses it and every recorder surface breaks.
  it("keeps the runtime self-contained so inlining cannot drop a dependency", () => {
    const topLevel = runtime.match(/^(import|export|const|let|var|function|class) /gm) ?? [];
    expect(topLevel).toHaveLength(1);
    expect(runtime).not.toMatch(/^import /m);
    expect(runtime.match(/^export function /gm) ?? []).toHaveLength(1);
  });

  // The standalone storage banner is the last child of the scrollable content region in the source (app.tsx
  // 5540, inside the div that closes at 5555), ahead of the recovery entry and the bottom bar that are its
  // siblings. Rendered as a sibling of the content region instead, it sits outside the scroll area and makes
  // the popover taller than the app's own layout (measured: 505 vs 495 px).
  it("keeps the storage banner inside the scrollable content region", () => {
    const ui = NodeFS.readFileSync(NodePath.join(import.meta.dirname, "ui", "index.tsx"), "utf8");
    const guard = "{!state.error && state.authed && state.storageMissing ? (";
    expect(ui.split(guard)).toHaveLength(2);
    const at = ui.indexOf(guard);
    // Between the banner and the popover's bottom bar there is one closing tag and the recovery entry, which is
    // what "last child of the content region" looks like in the markup.
    expect(
      ui.slice(at, at + 400),
      "the storage banner is not the last child of the content region",
    ).toMatch(/<\/div>\s*\{recoveryEntry\}/);
    expect(ui.slice(at, at + 400)).toContain("<StorageConnectionBanner");
  });

  it("inlines the runtime once and tells it which chrome is live", () => {
    // Two inlined copies would run the runtime twice; the flag decides whether the page drives its own chrome.
    expect((withAssets.match(/runRecorderRuntime/g) ?? []).length).toBe(1);
    expect(withAssets).toContain(")(true)");
    expect(engineOnly).toContain(")(false)");
    expect(idsIn(engineOnly).has("recorder-root")).toBe(false);
    expect(markupIds.has("recorder-root")).toBe(true);
  });
});
