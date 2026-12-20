// @effect-diagnostics nodeBuiltinImport:off -- Exercise the injected scripts in a separate page context.
import * as NodeVM from "node:vm";
import { afterEach, expect, it, vi } from "vite-plus/test";
import {
  annotationConflicts,
  headingSlugs,
  localLinks,
  markdownLinks,
  plannotatorBundle,
  plannotatorTextSizeScript,
  plannotatorMods,
  updatePlannotatorMods,
} from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/plannotatorMods.ts";

afterEach(() => vi.useRealTimers());

const span = (id: string, type: string, start: number, end: number, blockId = "block-3") => ({
  id,
  blockId,
  startOffset: start,
  endOffset: end,
  type,
});

it("pairs a deletion with a comment or another deletion on the same words, in document order", () => {
  expect(
    annotationConflicts([
      span("late", "DELETION", 0, 5, "block-9"),
      span("late-note", "COMMENT", 2, 4, "block-9"),
      span("cut", "DELETION", 0, 10),
      span("note", "COMMENT", 4, 12),
      span("other", "COMMENT", 11, 20),
      span("cut-again", "DELETION", 9, 11),
    ]),
  ).toEqual([
    ["cut", "note"],
    ["cut", "cut-again"],
    ["note", "cut-again"],
    ["late", "late-note"],
  ]);
});

it("ignores comments on comments, touching spans, other blocks and global notes", () => {
  expect(
    annotationConflicts([
      span("a", "COMMENT", 0, 10),
      span("b", "COMMENT", 2, 6),
      span("c", "DELETION", 10, 14),
      span("d", "DELETION", 0, 4, "block-4"),
      { id: "g", type: "GLOBAL_COMMENT" },
      { id: "empty", blockId: "block-3", startOffset: 3, endOffset: 3, type: "DELETION" },
    ]),
  ).toEqual([]);
});

it("finds link targets outside code, with offsets into the Markdown", () => {
  const source = [
    'See [setup](#setup) and `[no](#x)` and ![pic](./a.png "t").',
    "```md",
    "[code](#skip)",
    "```",
    '[ref]: <./notes.md> "x"',
    "[web](https://example.com/a(b))",
  ].join("\n");
  const found = markdownLinks(source);
  expect(found.map((link) => link.target)).toEqual([
    "#setup",
    "./a.png",
    "./notes.md",
    "https://example.com/a(b)",
  ]);
  for (const link of found) expect(source.slice(link.start, link.end)).toBe(link.target);
});

it("slugs headings the way GitHub does, including repeats, links and punctuation", () => {
  expect([
    ...headingSlugs(
      "# Plan & Goals\n## Setup\n## Setup\n### [Docs](x) `code`\n```\n# Not a heading\n```\n## Über uns ##",
    ),
  ]).toEqual(["plan--goals", "setup", "setup-1", "docs-code", "über-uns"]);
});

it("reports dead heading links and leaves external, absolute and valid links alone", () => {
  const source =
    "# Setup\n[ok](#setup) [bad](#nope) [enc](#Se%74up) [web](http://x.y) [abs](/etc) [f](./a.md#top)";
  const { dead, files } = localLinks(source);
  expect(dead.map((link) => source.slice(link.start, link.end))).toEqual(["#nope"]);
  expect(files.map((file) => file.path)).toEqual(["./a.md"]);
});

function page(draft: unknown, plan = "# Setup\n[gone](#nope)\n[file](./other.md)\n") {
  const doc = document.implementation.createHTMLDocument();
  doc.body.innerHTML =
    `<script src="${plannotatorBundle}"></script>` +
    '<div data-sticky-actions><button class="copy">Copy file</button></div>' +
    '<p data-block-id="block-3"><mark data-highlight-id="cut" data-highlight-id-extra="">Run</mark>' +
    '<mark data-highlight-id="note" data-highlight-id-extra="cut">th</mark></p>' +
    '<aside data-annotation-panel="true"><div class="flex justify-between"><div><h2>Annotations</h2></div></div>' +
    '<div data-annotation-id="cut"></div><div data-annotation-id="note"></div></aside>' +
    '<button id="send">Done</button><div><button>Wide</button><button>Focus</button><button id="modes-done">Done</button></div>' +
    '<button id="edit">Edit</button>';
  const fetch = vi.fn(async (url: string, init?: { body?: string }) => {
    if (url === "/api/draft") return { ok: true, status: 200, json: async () => draft };
    if (url === "/api/plan") return { ok: true, status: 200, json: async () => ({ plan }) };
    if (url === "/api/doc/exists") {
      const { paths } = JSON.parse(init!.body!) as { paths: string[] };
      return {
        ok: true,
        status: 200,
        json: async () => ({
          results: Object.fromEntries(paths.map((p) => [p, { status: "missing" }])),
        }),
      };
    }
    throw new Error(url);
  });
  const dispatch = vi.fn();
  const view = { state: { doc: { toString: () => plan } }, dispatch, focus: vi.fn() };
  const run = (mod: (typeof plannotatorMods)[number]) =>
    NodeVM.runInNewContext(mod.script!, {
      document: doc,
      window: { fetch, matchMedia: () => ({ matches: true }) },
      MutationObserver: MutationObserver,
      setTimeout,
      clearTimeout,
    }) as () => void;
  return { doc, fetch, run, view, dispatch };
}

const draft = { annotations: [span("cut", "DELETION", 0, 10), span("note", "COMMENT", 4, 12)] };
const settle = async () => {
  await vi.advanceTimersByTimeAsync(3500);
};

it.each([0, 1, 2, 3])("mounts only the enabled Plannotator mods (mask %i)", async (mask) => {
  vi.useFakeTimers();
  const { doc, run, fetch } = page(draft);
  const disposers = plannotatorMods.flatMap((mod, i) => (mask & (1 << i) ? [run(mod)] : []));
  expect(plannotatorMods.map((mod) => mod.id)).toEqual(["check-overlaps", "check-anchors"]);
  await settle();
  expect(doc.querySelector("[data-anw-overlap-check]") !== null).toBe((mask & 1) !== 0);
  expect(doc.querySelector("[data-anw-anchor-check]") !== null).toBe((mask & 2) !== 0);
  if (!mask) expect(fetch).not.toHaveBeenCalled();
  const before = doc.body.innerHTML;
  for (const dispose of disposers) dispose();
  expect(doc.querySelector("[data-anw-overlap-check], [data-anw-anchor-check]")).toBeNull();
  // Turning a mod off leaves the page exactly as the app rendered it.
  expect(doc.body.innerHTML).toBe(before.replace(/<button[^>]*data-anw-[^>]*>.*?<\/button>/g, ""));
});

it("adds both live checks to a running review, preserving its draft and the first observer", async () => {
  vi.useFakeTimers();
  const { doc, fetch } = page(draft);
  const guest = { document: doc, window: { fetch }, MutationObserver, setTimeout, clearTimeout };
  const apply = (mods: typeof plannotatorMods) =>
    NodeVM.runInNewContext(updatePlannotatorMods(mods), guest);
  const unsent = doc.createElement("textarea");
  unsent.value = "keep this annotation";
  doc.body.append(unsent);
  expect(apply(plannotatorMods.slice(1))).toEqual(["check-anchors"]);
  await settle();
  const anchor = doc.querySelector("[data-anw-anchor-check]");
  expect(anchor).not.toBeNull();
  expect(apply(plannotatorMods)).toEqual(["check-anchors", "check-overlaps"]);
  await settle();
  expect(doc.querySelector("[data-anw-anchor-check]")).toBe(anchor);
  expect(doc.querySelectorAll("[data-anw-overlap-check]")).toHaveLength(1);
  expect(unsent.value).toBe("keep this annotation");
  expect(unsent.parentElement).toBe(doc.body);
  expect(apply([])).toEqual([]);
  expect(doc.querySelector("[data-anw-anchor-check], [data-anw-overlap-check]")).toBeNull();
  doc.querySelector("script")!.remove();
  expect(apply(plannotatorMods)).toEqual([]);
});

it("highlights only the shared words and both cards, then clears on Escape", async () => {
  vi.useFakeTimers();
  const { doc, run } = page({
    annotations: [...draft.annotations, span("later", "COMMENT", 1, 3, "block-9")],
  });
  const dispose = run(plannotatorMods[0]!);
  await settle();
  const button = doc.querySelector<HTMLButtonElement>("[data-anw-overlap-check]")!;
  expect(button.textContent).toBe("Check overlaps · 1");
  const scroll = vi.fn();
  const shared = doc.querySelector('mark[data-highlight-id-extra="cut"]')!;
  doc.querySelector("mark")!.scrollIntoView = vi.fn();
  shared.scrollIntoView = scroll;
  button.click();
  await vi.advanceTimersByTimeAsync(10);
  expect(Array.from(doc.querySelectorAll("mark[data-anw-overlap]"))).toEqual([shared]);
  expect(doc.querySelectorAll("[data-annotation-id][data-anw-overlap]")).toHaveLength(2);
  expect(scroll).toHaveBeenCalledWith({ block: "center", behavior: "auto" });
  doc.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(doc.querySelector("[data-anw-overlap]")).toBeNull();
  dispose();
});

it("stays hidden when nothing overlaps or the page is a different Plannotator build", async () => {
  vi.useFakeTimers();
  const none = page({ annotations: [span("a", "COMMENT", 0, 4)] });
  none.run(plannotatorMods[0]!);
  await settle();
  expect(none.doc.querySelector("[data-anw-overlap-check]")).toBeNull();

  const other = page(draft);
  other.doc.querySelector("script")!.setAttribute("src", "/assets/index-NEW.js");
  other.run(plannotatorMods[0]!);
  other.run(plannotatorMods[1]!);
  await settle();
  expect(other.fetch).not.toHaveBeenCalled();
  expect(other.doc.querySelector("[data-anw-overlap-check], [data-anw-anchor-check]")).toBeNull();
});

it("jumps from a dead link to its Markdown in the editor and keeps the page otherwise intact", async () => {
  vi.useFakeTimers();
  const plan = "# Setup\n[gone](#nope)\n[file](./other.md)\n";
  const { doc, run, view, dispatch } = page(draft, plan);
  doc.body.insertAdjacentHTML("beforeend", '<div class="cm-content"></div>');
  (doc.querySelector(".cm-content") as unknown as { cmTile: unknown }).cmTile = { root: { view } };
  const dispose = run(plannotatorMods[1]!);
  await settle();
  const button = doc.querySelector<HTMLButtonElement>("[data-anw-anchor-check]")!;
  expect(button.textContent).toBe("Check anchors · 2");
  expect(button.className).toBe("copy");
  button.click();
  await vi.advanceTimersByTimeAsync(10);
  expect(dispatch).toHaveBeenLastCalledWith({
    selection: { anchor: plan.indexOf("#nope"), head: plan.indexOf("#nope") + 5 },
    scrollIntoView: true,
  });
  button.click();
  await vi.advanceTimersByTimeAsync(10);
  expect(dispatch).toHaveBeenLastCalledWith({
    selection: { anchor: plan.indexOf("./other.md"), head: plan.indexOf("./other.md") + 10 },
    scrollIntoView: true,
  });
  // The editor was already open, so Escape leaves the view as the person had it.
  const modesDone = vi.fn();
  doc.querySelector("#modes-done")!.addEventListener("click", modesDone);
  doc.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(modesDone).not.toHaveBeenCalled();
  dispose();
  expect(doc.querySelector("[data-anw-anchor-check]")).toBeNull();
});

it("returns to the reading view on Escape only when the jump opened the editor", async () => {
  vi.useFakeTimers();
  const { doc, run, view, dispatch } = page(draft);
  const send = vi.fn();
  const modesDone = vi.fn();
  doc.querySelector("#send")!.addEventListener("click", send);
  doc.querySelector("#modes-done")!.addEventListener("click", modesDone);
  doc.querySelector("#edit")!.addEventListener("click", () => {
    doc.body.insertAdjacentHTML("beforeend", '<div class="cm-content"></div>');
    (doc.querySelector(".cm-content") as unknown as { cmTile: unknown }).cmTile = {
      root: { view },
    };
  });
  const dispose = run(plannotatorMods[1]!);
  await settle();
  doc.querySelector<HTMLButtonElement>("[data-anw-anchor-check]")!.click();
  await vi.advanceTimersByTimeAsync(500);
  expect(dispatch).toHaveBeenCalledOnce();
  doc.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(modesDone).toHaveBeenCalledOnce();
  expect(send).not.toHaveBeenCalled();
  doc.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(modesDone).toHaveBeenCalledOnce();
  dispose();
});

it("advances through broken links across Edit and Escape when the toolbar unmounts", async () => {
  vi.useFakeTimers();
  const plan = "# Rules\n[weather](#weather-policy)\n[notes](./missing.md)\n[map](#map)\n";
  const { doc, run, view, dispatch } = page(draft, plan);
  const actions = doc.querySelector("[data-sticky-actions]")!;
  doc.querySelector("#edit")!.addEventListener("click", () => {
    actions.remove();
    const content = doc.createElement("div");
    content.className = "cm-content";
    Object.assign(content, { cmTile: { root: { view } } });
    doc.body.append(content);
  });
  doc.querySelector("#modes-done")!.addEventListener("click", () => {
    doc.querySelector(".cm-content")!.remove();
    doc.body.append(actions);
  });
  const dispose = run(plannotatorMods[1]!);
  await settle();
  for (const target of ["#weather-policy", "./missing.md", "#map", "#weather-policy"]) {
    doc.querySelector<HTMLButtonElement>("[data-anw-anchor-check]")!.click();
    await settle();
    const anchor = plan.indexOf(target);
    expect(dispatch).toHaveBeenLastCalledWith({
      selection: { anchor, head: anchor + target.length },
      scrollIntoView: true,
    });
    doc.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await settle();
  }
  dispose();
});

it("keeps the next overlap when the annotations panel closes and reopens", async () => {
  vi.useFakeTimers();
  const { doc, run } = page({
    annotations: [...draft.annotations, span("second", "COMMENT", 6, 9)],
  });
  const panel = doc.querySelector("aside")!;
  panel.insertAdjacentHTML("beforeend", '<div data-annotation-id="second"></div>');
  doc
    .querySelector("p")!
    .insertAdjacentHTML(
      "beforeend",
      '<mark data-highlight-id="other" data-highlight-id-extra="second;cut">day</mark>',
    );
  for (const node of doc.querySelectorAll("mark")) node.scrollIntoView = vi.fn();
  const dispose = run(plannotatorMods[0]!);
  await settle();
  for (const id of ["note", "second", "note"]) {
    doc.querySelector<HTMLButtonElement>("[data-anw-overlap-check]")!.click();
    await settle();
    expect(doc.querySelectorAll("mark[data-anw-overlap]")).toHaveLength(1);
    expect(doc.querySelector("mark[data-anw-overlap]")?.textContent).toBe(
      id === "note" ? "th" : "day",
    );
    expect(doc.querySelectorAll("[data-annotation-id][data-anw-overlap]")).toHaveLength(2);
    expect(doc.querySelector('[data-annotation-id="' + id + '"][data-anw-overlap]')).not.toBeNull();
    doc.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(doc.querySelector("[data-anw-overlap]")).toBeNull();
    panel.remove();
    await settle();
    doc.body.append(panel);
    await settle();
  }
  dispose();
});

it("marks only the shared words in nested annotations restored from a draft", async () => {
  vi.useFakeTimers();
  const { doc, run } = page(draft);
  doc.querySelector("p")!.innerHTML =
    '<mark data-bind-id="cut">new </mark><mark data-bind-id="note"><mark data-bind-id="cut">weekend ferry</mark></mark><mark data-bind-id="cut"> service</mark>';
  const target = doc.querySelector("mark mark")!;
  target.scrollIntoView = vi.fn();
  const dispose = run(plannotatorMods[0]!);
  await settle();
  doc.querySelector<HTMLButtonElement>("[data-anw-overlap-check]")!.click();
  await settle();
  expect(Array.from(doc.querySelectorAll("mark[data-anw-overlap]"))).toEqual([target]);
  dispose();
  expect(doc.querySelector("[data-anw-overlap]")).toBeNull();
});

it("uses the pinned Settings controls and verifies both the button and document", async () => {
  const page = document.implementation.createHTMLDocument();
  Object.defineProperty(page, "hidden", { value: false });
  Object.defineProperty(page, "getSelection", { value: () => null });
  page.addEventListener("click", () => {
    for (const button of page.querySelectorAll("button")) button.checkVisibility = () => true;
  });
  page.body.innerHTML = `<script src="${plannotatorBundle}"></script><header data-app-header="true"><div><button aria-label="Options" aria-expanded="false">Options</button></div></header><p data-doc-text-root>Plan</p>`;
  const trigger = page.querySelector("button")!;
  let clicks = 0;
  let applies = true;
  trigger.onclick = () => {
    const menu = page.createElement("div");
    menu.setAttribute("data-pn-dismissable-popover", "true");
    menu.innerHTML = "<button>Settings</button>";
    trigger.after(menu);
    menu.querySelector("button")!.onclick = () => {
      menu.remove();
      const dialog = page.createElement("div");
      dialog.setAttribute("role", "dialog");
      dialog.setAttribute("aria-labelledby", "plannotator-settings-title");
      dialog.innerHTML =
        '<button aria-label="Close settings"></button><nav><button>Display</button></nav>';
      page.body.append(dialog);
      dialog.querySelector("button")!.onclick = () => dialog.remove();
      dialog.querySelector("nav button")!.addEventListener("click", () => {
        const current = page.documentElement.dataset.docTextSize ?? "15";
        const group = page.createElement("div");
        group.setAttribute("data-document-text-size-setting", "");
        group.innerHTML =
          '<div role="group" aria-labelledby="document-text-size-label">' +
          [13, 15, 17, 19, 21]
            .map((value) => `<button aria-pressed="${current === String(value)}">${value}</button>`)
            .join("") +
          "</div>";
        dialog.append(group);
        for (const button of group.querySelectorAll("button")) {
          button.onclick = () => {
            clicks++;
            group.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
            button.setAttribute("aria-pressed", "true");
            if (!applies) return;
            const size = Number(button.textContent);
            if (size === 15) {
              delete page.documentElement.dataset.docTextSize;
              page.documentElement.style.removeProperty("--doc-text-scale");
            } else {
              page.documentElement.dataset.docTextSize = String(size);
              page.documentElement.style.setProperty("--doc-text-scale", String(size / 15));
            }
          };
        }
      });
    };
  };
  const apply = (value: number) =>
    NodeVM.runInNewContext(plannotatorTextSizeScript(value), {
      document: page,
      requestAnimationFrame: (fn: () => void) => fn(),
    }) as Promise<boolean>;
  expect(await apply(19)).toBe(true);
  expect(page.documentElement.dataset.docTextSize).toBe("19");
  expect(await apply(19)).toBe(true);
  expect(clicks).toBe(1);
  expect(await apply(15)).toBe(true);
  expect(page.documentElement.dataset.docTextSize).toBeUndefined();
  applies = false;
  expect(await apply(21)).toBe(false);
  expect(page.querySelector('[role="dialog"]')).toBeNull();
  trigger.click();
  page.querySelector<HTMLButtonElement>("[data-pn-dismissable-popover] button")!.click();
  const own = page.querySelector('[role="dialog"]');
  expect(await apply(17)).toBe(false);
  expect(page.querySelector('[role="dialog"]')).toBe(own);
  expect(clicks).toBe(3);
  applies = true;
  page.querySelector<HTMLButtonElement>("nav button")!.click();
  expect(await apply(17)).toBe(true);
  expect(page.documentElement.dataset.docTextSize).toBe("17");
  expect(await apply(15)).toBe(true);
  expect(page.querySelector('[role="dialog"]')).toBe(own);
  expect(page.querySelector("[data-doc-text-root]")!.textContent).toBe("Plan");
  expect(await apply(18)).toBe(false);
  page.querySelector("script")!.remove();
  expect(await apply(19)).toBe(false);
  expect(clicks).toBe(5);
});
