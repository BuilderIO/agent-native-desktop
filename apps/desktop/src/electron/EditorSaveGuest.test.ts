import * as NodeVM from "node:vm";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { expect, it, vi } from "vite-plus/test";
import { editorSaveScript } from "./EditorSaveGuest.ts";

class FakeElement extends EventTarget {
  children: FakeElement[] = [];
  parent: FakeElement | undefined;
  dataset = {};
  style = {};
  textContent = "";
  href = "";
  download = "";
  setAttribute() {}
  get firstElementChild() {
    return this.children[0];
  }
  append(...added: FakeElement[]) {
    for (const child of added) child.parent = this;
    this.children.push(...added);
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((item) => item !== this);
  }
  click() {
    this.dispatchEvent(new Event("click"));
  }
}

// The windows of one app: each channel hears what the others say, not itself.
function windows() {
  const open = new Set<EventTarget>();
  return class extends EventTarget {
    constructor() {
      super();
      open.add(this);
    }
    postMessage(data: unknown) {
      for (const other of open)
        if (other !== this) other.dispatchEvent(new MessageEvent("message", { data }));
    }
  };
}

// The time tells two older versions apart.
const older = /^Notes \(earlier \d\d\.\d\d\.\d\d\.\d{3}\)\.docx$/;

function editor(app: string, BroadcastChannel = windows()) {
  class Anchor extends FakeElement {}
  const body = new FakeElement();
  const canvas = { focus: vi.fn() };
  const marks = new Set<string>();
  const made: Anchor[] = [];
  const drawings = [
    { title: "sound.svg", dirty: false },
    { title: "other.svg", dirty: false },
  ];
  const win = Object.assign(new EventTarget(), {
    setTimeout: (_callback: () => void) => 0,
    clearTimeout: () => {},
    requestAnimationFrame: (callback: () => void) => callback(),
    vectorcraft: {
      docInspect: async () => ({ uid: 1, title: drawings[0]!.title }),
      uiInspect: async () => ({ documents: drawings }),
      execute: async (_: string, { index, saved }: { index: number; saved: boolean }) => {
        drawings[index]!.dirty = !saved;
      },
    },
  });
  const files: Blob[] = [];
  const links = {
    createObjectURL: (blob: Blob) => `blob:${files.push(blob) - 1}`,
    revokeObjectURL: () => {},
  };
  const script = editorSaveScript(
    new URL(`t3code://${app}.artcraft.invalid/`),
    artcraftCatalog.find((item) => item.id === app)!.web!,
    "t3code://desktop.invalid",
  );
  NodeVM.runInNewContext(script.replace(/^<script>|<\/script>$/g, ""), {
    window: win,
    URL: links,
    Blob,
    BroadcastChannel,
    HTMLElement: FakeElement,
    HTMLAnchorElement: Anchor,
    document: {
      querySelector: () => canvas,
      body,
      documentElement: {
        toggleAttribute: (name: string, on: boolean) =>
          void (on ? marks.add(name) : marks.delete(name)),
      },
      createElement: (tag: string) => {
        if (tag !== "a") return new FakeElement();
        made.push(new Anchor());
        return made.at(-1);
      },
    },
  });
  const save = (name: string, contents = "work") => {
    const link = new Anchor();
    link.download = name;
    link.href = links.createObjectURL(new Blob([contents]));
    link.click();
  };
  const finish = async (state: string, at = files.length - 1, name?: string) => {
    const handled = !win.dispatchEvent(
      new CustomEvent("agentNative.download", {
        cancelable: true,
        detail: { url: `blob:${at}`, state, ...(name ? { name } : {}) },
      }),
    );
    for (let index = 0; index < 20; index++) await Promise.resolve();
    return handled;
  };
  const unsaved = () => marks.has("data-agent-native-not-saved");
  const suggested = () => made.at(-1)?.download;
  const notices = () => body.children[0]?.children ?? [];
  const press = async () => {
    win.dispatchEvent(new Event("pointerdown"));
    for (let index = 0; index < 10; index++) await Promise.resolve();
  };
  return { win, save, finish, drawings, unsaved, suggested, notices, canvas, press, files };
}

it.each(["cancelled", "interrupted"])(
  "marks a drawing unsaved after a %s save and keeps its file until a save completes",
  async (state) => {
    const { win, save, finish, drawings, notices, press } = editor("vectorcraft");
    await press();
    save("sound.svg");
    await finish(state);
    expect(drawings.map((drawing) => drawing.dirty)).toEqual([true, false]);
    expect(notices()).toHaveLength(1);

    const started = Promise.withResolvers<string>();
    win.vectorcraft.execute = async (command) => {
      save("sound.svg", "round, moved");
      started.resolve(command);
    };
    notices()[0]!.children[1]!.click();
    expect(await started.promise).toBe("file.save");
    await finish("completed", 1);
    expect(notices()).toEqual([]);
  },
);

it("leaves a saved drawing alone", async () => {
  const { save, finish, drawings, notices } = editor("vectorcraft");
  save("sound.svg");
  await finish("completed");
  expect(drawings.map((drawing) => drawing.dirty)).toEqual([false, false]);
  expect(notices()).toEqual([]);
});

it("counts as unsaved while the save window is open", async () => {
  const { save, finish, unsaved } = editor("designcraft");
  save("poster.design");
  expect(unsaved()).toBe(true);
  await finish("completed");
  expect(unsaved()).toBe(false);
});

it("keeps every cancelled file when two documents have the same name", async () => {
  const { save, finish, unsaved, suggested, notices } = editor("wordcraft");
  save("Notes.docx", "first");
  await finish("cancelled");
  save("Notes.docx", "second");
  await finish("cancelled");
  expect(notices()).toHaveLength(2);

  save("Notes.docx", "second");
  await finish("completed");
  expect(notices()).toHaveLength(2);
  notices()[1]!.children[2]!.click();
  expect(notices()).toHaveLength(1);
  expect(notices()[0]!.children[0]!.textContent).toBe("An earlier “Notes.docx” wasn't saved.");
  expect(unsaved()).toBe(true);

  notices()[0]!.children[1]!.click();
  expect(suggested()).toMatch(older);
  await finish("completed");
  expect(notices()).toEqual([]);
  expect(unsaved()).toBe(false);
});

it("suggests another name for an older file once a newer one is saved from its notice", async () => {
  const { save, finish, suggested, notices } = editor("wordcraft");
  save("Notes.docx", "first");
  await finish("cancelled");
  save("Notes.docx", "second");
  await finish("cancelled");
  notices()[1]!.children[1]!.click();
  expect(suggested()).toMatch(older);
  await finish("completed");
  notices()[0]!.children[1]!.click();
  expect(suggested()).toMatch(older);
});

it("suggests another name for an older file once another window saved a newer one", async () => {
  const channel = windows();
  const first = editor("wordcraft", channel);
  const second = editor("wordcraft", channel);
  first.save("Notes.docx", "first");
  await first.finish("cancelled");
  second.save("Notes.docx", "second");
  await second.finish("completed");
  first.notices()[0]!.children[1]!.click();
  expect(first.suggested()).toMatch(older);
});

it("suggests a name of its own for each older file", async () => {
  const { save, finish, suggested, notices } = editor("wordcraft");
  for (const contents of ["first", "second"]) {
    save("Notes.docx", contents);
    await finish("cancelled");
  }
  save("Notes.docx", "third");
  await finish("completed");
  notices()[1]!.children[1]!.click();
  const second = suggested();
  await finish("completed");
  notices()[0]!.children[1]!.click();
  expect(second).toMatch(older);
  expect(suggested()).toMatch(older);
  expect(suggested() === second).toBe(false);
});

it("suggests another name when a save fails after a newer one completed", async () => {
  const { save, finish, suggested, notices } = editor("wordcraft");
  save("Notes.docx", "first");
  save("Notes.docx", "second");
  await finish("completed");
  await finish("interrupted", 0);
  expect(notices()[0]!.children[0]!.textContent).toBe("An earlier “Notes.docx” wasn't saved.");
  notices()[0]!.children[1]!.click();
  expect(suggested()).toMatch(older);
});

it("keeps the file but marks no drawing when two have the same title", async () => {
  const { save, finish, drawings, unsaved, notices, press } = editor("vectorcraft");
  drawings[1]!.title = "sound.svg";
  await press();
  save("sound.svg");
  await finish("cancelled");
  expect(drawings.map((drawing) => drawing.dirty)).toEqual([false, false]);
  expect(notices()).toHaveLength(1);
  expect(unsaved()).toBe(true);
});

it("signals handled via preventDefault only when the guest owns that blob URL", async () => {
  const { save, finish } = editor("effectcraft");
  expect(await finish("cancelled", 99)).toBe(false);
  save("project.ecproj");
  expect(await finish("cancelled")).toBe(true);
  expect(await finish("cancelled")).toBe(false);
});

it.each(["gridcraft", "deckcraft", "wordcraft", "pdfcraft"])(
  "keeps a cancelled %s save unless that installed copy waits for Desktop's answer",
  async (id) => {
    const older = editor(id);
    older.save("Work.file");
    expect(await older.finish("cancelled")).toBe(false);
    expect(older.notices()).toHaveLength(1);
    expect(older.unsaved()).toBe(true);

    const current = editor(id);
    const answers: string[] = [];
    current.win.addEventListener("keydown", () => {});
    current.win.addEventListener("agentNative.download", (event) => {
      answers.push((event as CustomEvent<{ state: string }>).detail.state);
      if (id === "wordcraft" || id === "pdfcraft") event.preventDefault();
    });
    current.save("Work.file");
    expect(await current.finish("cancelled")).toBe(true);
    expect(answers).toEqual(["cancelled"]);
    expect(current.notices()).toEqual([]);
    expect(current.unsaved()).toBe(false);
  },
);

it("keeps the stage and a retry when the editor stops listening during Save", async () => {
  const { win, save, finish, notices, unsaved, suggested } = editor("gridcraft");
  const listener = () => {};
  win.addEventListener("agentNative.download", listener);
  save("Book.xlsx");
  win.removeEventListener("agentNative.download", listener);
  expect(await finish("cancelled")).toBe(false);
  expect(unsaved()).toBe(true);
  expect(notices()[0]!.children.map((child) => child.textContent)).toEqual([
    "“Book.xlsx” wasn't saved.",
    "Save earlier copy…",
    "Don't save",
  ]);
  win.addEventListener("agentNative.download", listener);
  notices()[0]!.children[1]!.click();
  expect(suggested()).toMatch(/^Book .*earlier.*\.xlsx$/);
  expect(await finish("cancelled")).toBe(false);
  expect(notices()).toHaveLength(1);
  notices()[0]!.children[1]!.click();
  await finish("completed");
  expect(notices()).toEqual([]);
  expect(unsaved()).toBe(false);
});

it("keeps an interrupted save after a one-time startup listener has run", async () => {
  const { win, save, finish, notices, unsaved } = editor("deckcraft");
  win.addEventListener("agentNative.download", () => {}, { once: true });
  expect(await finish("completed", 99)).toBe(false);
  save("Slides.pptx");
  expect(await finish("interrupted")).toBe(false);
  expect(unsaved()).toBe(true);
  expect(notices()).toHaveLength(1);
  notices()[0]!.children[2]!.click();
  expect(unsaved()).toBe(false);
});

it("keeps a cancelled save if WordCraft ignores that particular answer", async () => {
  const { win, save, finish, notices, unsaved } = editor("wordcraft");
  win.addEventListener("agentNative.download", () => {});
  save("Notes.docx");
  expect(await finish("cancelled")).toBe(false);
  expect(unsaved()).toBe(true);
  expect(notices()).toHaveLength(1);
});

it("gives only the owning WordCraft document its own name when Desktop omits it", async () => {
  const { win, save, finish, unsaved } = editor("wordcraft");
  const names: (string | undefined)[] = [];
  win.addEventListener("agentNative.download", (event) => {
    const { name } = (event as CustomEvent<{ name?: string }>).detail;
    names.push(name);
    if (name) event.preventDefault();
  });
  save("Notes.docx");
  expect(await finish("completed", 99)).toBe(false);
  expect(await finish("completed")).toBe(true);
  save("Notes.docx");
  expect(await finish("completed", 1, "Chosen.docx")).toBe(true);
  expect(names).toEqual([undefined, "Notes.docx", "Chosen.docx"]);
  expect(unsaved()).toBe(false);
});

it("reaches an older cached release of an editor that now waits for Desktop's answer", () => {
  const older = { version: "0.0.1", sha256: "0".repeat(64) };
  const script = (id: string) =>
    editorSaveScript(
      new URL(`t3code://${id}.artcraft.invalid/`),
      older,
      "t3code://desktop.invalid",
    );
  for (const id of ["gridcraft", "deckcraft", "wordcraft", "pdfcraft"])
    expect(script(id)).not.toBe("");
  expect(script("vectorcraft")).toBe("");
});

it("keeps showing a cancelled save in an editor that only listens while it opens a file", async () => {
  const { win, save, finish, notices } = editor("filmcraft");
  win.addEventListener("agentNative.download", () => {});
  save("Film.fcp");
  await finish("cancelled");
  expect(notices()).toHaveLength(1);
});

it("retires only the saved drawing's older copy across edits and Save As", async () => {
  const { win, save, finish, notices, drawings, suggested, unsaved, press } = editor("vectorcraft");
  await press();
  save("sound.svg", "original");
  await finish("cancelled");
  const first = notices()[0]!;
  expect(first.children[1]!.textContent).toContain("current");
  win.vectorcraft.docInspect = async () => ({ uid: 2, title: "sound.svg" });
  await press();
  save("sound.svg", "original");
  await finish("cancelled");
  expect(notices()).toHaveLength(2);
  drawings[0]!.title = "Iris.svg";
  win.vectorcraft.docInspect = async () => ({ uid: 1, title: "Iris.svg" });
  await press();
  save("Iris.svg", "with circle");
  await finish("completed", 2, "Iris.svg");
  expect(notices()).toHaveLength(1);
  expect(notices()).not.toContain(first);
  first.children[1]!.click();
  expect(suggested()).toBeUndefined();
  expect(unsaved()).toBe(true);
});

it("keeps a cancelled drawing through an export and a failed save", async () => {
  const { win, save, finish, notices, unsaved, press } = editor("vectorcraft");
  await press();
  save("sound.svg", "original");
  await finish("cancelled");
  await press();
  save("picture.svg", "export");
  await finish("completed");
  await press();
  save("sound.svg", "with circle");
  await finish("interrupted");
  expect(notices()).toHaveLength(2);
  win.dispatchEvent(Object.assign(new Event("keydown"), { key: "s", code: "KeyS", metaKey: true }));
  save("sound.svg", "with circle");
  await finish("completed");
  expect(notices()).toHaveLength(0);
  expect(unsaved()).toBe(false);
});

it("requires a separate choice to save an earlier copy after switching drawings", async () => {
  const { win, save, finish, notices, suggested, press } = editor("vectorcraft");
  await press();
  save("sound.svg");
  await finish("cancelled");
  win.vectorcraft.docInspect = async () => ({ uid: 2, title: "sound.svg" });
  const button = notices()[0]!.children[1]!;
  button.click();
  await vi.waitFor(() => expect(button.textContent).toBe("Save earlier copy…"));
  expect(suggested()).toBeUndefined();
  button.click();
  expect(suggested()).toMatch(/^sound .*earlier.*\.svg$/);
  await finish("cancelled");
  win.vectorcraft.docInspect = async () => ({ uid: 1, title: "sound.svg" });
  win.dispatchEvent(new Event("pointerup"));
  await vi.waitFor(() => expect(button.textContent).toBe("Save current drawing…"));
  expect(notices()).toHaveLength(1);
});

it("keeps a closed logo when the next drawing has the same name and saves successfully", async () => {
  const { win, press, save, finish, notices, unsaved, suggested, files } = editor("vectorcraft");
  let active = 2;
  win.vectorcraft.docInspect = async () => ({ uid: active, title: "logo.svg" });
  await press();
  save("logo.svg", "B");
  await finish("completed");
  active = 1;
  await press();
  active = 2;
  save("logo.svg", "A");
  await finish("cancelled");
  await press();
  save("logo.svg", "B edited");
  await finish("completed");
  expect(notices()).toHaveLength(1);
  expect(unsaved()).toBe(true);
  const button = notices()[0]!.children[1]!;
  expect(button.textContent).toBe("Save earlier copy…");
  button.click();
  expect(suggested()).toMatch(/^logo .*earlier.*\.svg$/);
  expect(await files.at(-1)!.text()).toBe("A");
});

it("shows a cancelled drawing immediately even if the editor never answers", async () => {
  const { win, save, finish, notices } = editor("vectorcraft");
  win.vectorcraft.docInspect = () => new Promise(() => {});
  win.dispatchEvent(Object.assign(new Event("keydown"), { key: "s", code: "KeyS", ctrlKey: true }));
  save("logo.svg");
  await finish("cancelled");
  expect(notices()[0]?.children[1]?.textContent).toBe("Save earlier copy…");
});

it("keeps an earlier poster separate and returns focus on retry and dismissal", async () => {
  const { save, finish, notices, suggested, unsaved, canvas } = editor("designcraft");
  save("poster.design", "first");
  await finish("cancelled");
  save("poster.design", "second");
  await finish("completed");
  expect(notices()).toHaveLength(1);
  expect(unsaved()).toBe(true);
  const bar = notices()[0]!;
  expect(bar.children[1]!.textContent).toBe("Save earlier copy…");
  bar.children[1]!.click();
  expect(suggested()).toMatch(/^poster .*earlier.*\.design$/);
  await finish("cancelled");
  expect(canvas.focus).toHaveBeenCalledOnce();
  bar.children[2]!.click();
  expect(canvas.focus).toHaveBeenCalledTimes(2);
  expect(notices()).toHaveLength(0);
  expect(unsaved()).toBe(false);
});

it("allows recovery while an unrelated download is still waiting for a result", async () => {
  const { save, finish, notices, suggested } = editor("designcraft");
  save("poster.design");
  await finish("cancelled");
  save("other.design");
  notices()[0]!.children[1]!.click();
  expect(suggested()).toMatch(/^poster .*earlier.*\.design$/);
});

it.each(["Enter", "KeyS"])(
  "retires the previous drawing after confirming with %s",
  async (code) => {
    const { win, press, save, finish, notices, unsaved } = editor("vectorcraft");
    await press();
    save("sound.svg");
    await finish("cancelled");
    win.dispatchEvent(
      Object.assign(new Event("keydown"), {
        code,
        key: code === "KeyS" ? "ы" : "Enter",
        ctrlKey: code === "KeyS",
      }),
    );
    save("sound.svg", "edited");
    await finish("completed");
    expect(notices()).toHaveLength(0);
    expect(unsaved()).toBe(false);
  },
);

it("restores the close prompt and offers the current drawing after Enter in Save As", async () => {
  const { win, press, save, finish, notices, drawings, unsaved } = editor("vectorcraft");
  await press();
  win.dispatchEvent(Object.assign(new Event("keydown"), { code: "Enter", key: "Enter" }));
  save("sound.svg");
  await finish("cancelled");
  const bar = notices()[0]!;
  expect(bar.children[1]!.textContent).toContain("current");
  bar.children[2]!.click();
  expect(unsaved()).toBe(false);
  expect(drawings[0]!.dirty).toBe(true);
});

it("restores the close prompt even when the download has no gesture", async () => {
  const { save, finish, drawings, notices } = editor("vectorcraft");
  save("sound.svg");
  await finish("cancelled");
  expect(notices()[0]!.children[1]!.textContent).toContain("earlier");
  expect(drawings[0]!.dirty).toBe(true);
});

it("does not reuse the front tab from before a background close confirmation", async () => {
  const { win, press, save, finish, notices } = editor("vectorcraft");
  let active = 2;
  win.vectorcraft.docInspect = async () => ({ uid: active, title: "logo.svg" });
  await press();
  active = 1;
  win.dispatchEvent(Object.assign(new Event("keydown"), { code: "Enter", key: "Enter" }));
  active = 2;
  save("logo.svg", "A");
  await finish("cancelled");
  await press();
  save("logo.svg", "B");
  await finish("completed");
  expect(notices()[0]?.children[1]?.textContent).toContain("earlier");
});

it("ignores the second click of a double click on an earlier copy", async () => {
  const { save, finish, notices, files } = editor("designcraft");
  save("poster.design");
  await finish("cancelled");
  const button = notices()[0]!.children[1]!;
  button.click();
  button.dispatchEvent(Object.assign(new Event("click"), { detail: 2 }));
  expect(files).toHaveLength(2);
});

it("restores the verified active drawing when another has the same name", async () => {
  const { win, save, finish, drawings, press } = editor("vectorcraft");
  drawings[1]!.title = "sound.svg";
  win.vectorcraft.uiInspect = async () => ({ documents: drawings, activeDocument: 1 });
  await press();
  save("sound.svg");
  await finish("cancelled");
  expect(drawings.map((doc) => doc.dirty)).toEqual([false, true]);
});

it.each([
  ["s", "Semicolon", true],
  ["S", "KeyD", true],
  [" ", "Space", false],
])("identifies a drawing saved with %s on %s", async (key, code, ctrlKey) => {
  const { win, save, finish, notices } = editor("vectorcraft");
  win.dispatchEvent(Object.assign(new Event("keydown"), { key, code, ctrlKey }));
  save("sound.svg");
  await finish("cancelled");
  expect(notices()[0]?.children[1]?.textContent).toBe("Save current drawing…");
});

it("does not associate a later download with Dvorak Ctrl+O", async () => {
  const { win, save, finish, notices } = editor("vectorcraft");
  win.dispatchEvent(Object.assign(new Event("keydown"), { key: "o", code: "KeyS", ctrlKey: true }));
  save("sound.svg");
  await finish("cancelled");
  expect(notices()[0]?.children[1]?.textContent).toBe("Save earlier copy…");
});

it("keeps focus on the canvas throughout a double click", async () => {
  const { save, finish, notices, canvas, press } = editor("vectorcraft");
  await press();
  save("sound.svg");
  await finish("cancelled");
  const button = notices()[0]!.children[1]!;
  for (const detail of [1, 2]) {
    expect(button.dispatchEvent(new Event("mousedown", { cancelable: true }))).toBe(false);
    button.dispatchEvent(Object.assign(new Event("click"), { detail }));
    expect(button).not.toHaveProperty("disabled", true);
  }
  expect(canvas.focus).toHaveBeenCalledTimes(2);
});

it("offers the kept file if checking the drawing times out and ignores a late answer", async () => {
  const { win, press, save, finish, notices, suggested } = editor("vectorcraft");
  await press();
  save("sound.svg");
  await finish("cancelled");
  const answer = Promise.withResolvers<{ uid: number; title: string }>();
  win.vectorcraft.docInspect = () => answer.promise;
  const execute = vi.spyOn(win.vectorcraft, "execute");
  let expire: (() => void) | undefined;
  win.setTimeout = (callback) => {
    expire = callback;
    return 0;
  };
  const button = notices()[0]!.children[1]!;
  button.click();
  expect(button.textContent).toBe("Checking drawing…");
  expire?.();
  await vi.waitFor(() => expect(button.textContent).toBe("Save earlier copy…"));
  answer.resolve({ uid: 1, title: "sound.svg" });
  button.click();
  expect(suggested()).toMatch(/^sound .*earlier.*\.svg$/);
  await finish("completed");
  expect(execute).not.toHaveBeenCalled();
});
