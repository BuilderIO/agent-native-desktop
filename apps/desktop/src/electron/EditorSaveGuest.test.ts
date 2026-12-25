import * as NodeVM from "node:vm";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { expect, it } from "vite-plus/test";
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

// Node reads a blob outside the promise queue, so a test couldn't tell when it is done.
class Work extends Blob {
  contents: string;
  constructor(contents: string) {
    super([contents]);
    this.contents = contents;
  }
  override async arrayBuffer() {
    return new TextEncoder().encode(this.contents).buffer;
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
  class Input extends FakeElement {
    type = "";
  }
  const body = new FakeElement();
  const marks = new Set<string>();
  const attrs = new Map<string, string>();
  const made: Anchor[] = [];
  const events: string[] = [];
  const activation = { isActive: true };
  const drawings = [
    { title: "sound.svg", dirty: false },
    { title: "other.svg", dirty: false },
  ];
  const win = Object.assign(new EventTarget(), {
    setTimeout: () => 0,
    vectorcraft: {
      uiInspect: async () => ({ documents: drawings }),
      execute: async (_: string, { index, saved }: { index: number; saved: boolean }) => {
        drawings[index]!.dirty = !saved;
      },
    },
  });
  let count = 0;
  const links = { createObjectURL: () => `blob:${count++}`, revokeObjectURL: () => {} };
  const script = editorSaveScript(
    new URL(`t3code://${app}.artcraft.invalid/`),
    artcraftCatalog.find((item) => item.id === app)!.web!,
    "t3code://desktop.invalid",
  );
  NodeVM.runInNewContext(script.replace(/^<script>|<\/script>$/g, ""), {
    window: win,
    navigator: { userActivation: activation },
    URL: links,
    Blob,
    Event,
    BroadcastChannel,
    queueMicrotask,
    HTMLElement: FakeElement,
    HTMLAnchorElement: Anchor,
    HTMLInputElement: Input,
    document: {
      body,
      documentElement: {
        toggleAttribute: (name: string, on: boolean) =>
          void (on ? marks.add(name) : marks.delete(name)),
        setAttribute: (name: string, value: string) => void attrs.set(name, value),
        removeAttribute: (name: string) => void attrs.delete(name),
        getAttribute: (name: string) => attrs.get(name) ?? null,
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
    link.href = (links.createObjectURL as (blob: Blob) => string)(new Work(contents));
    link.addEventListener("click", () => events.push(`save:${name}`));
    link.click();
  };
  const pick = (label = "open", type = "file") => {
    const input = new Input();
    input.type = type;
    input.addEventListener("click", () => events.push(`open:${label}`));
    input.addEventListener("cancel", () => events.push(`cancel:${label}`));
    input.click();
    return input;
  };
  const finish = async (state: string, at = count - 1) => {
    win.dispatchEvent(
      new CustomEvent("agentNative.download", { detail: { url: `blob:${at}`, state } }),
    );
    for (let index = 0; index < 20; index++) await Promise.resolve();
  };
  const flush = async () => {
    for (let index = 0; index < 5; index++) await Promise.resolve();
  };
  const unsaved = () => marks.has("data-agent-native-not-saved");
  const pendingOpenAttr = () => attrs.get("data-agent-native-pending-open") ?? null;
  const suggested = () => made.at(-1)?.download;
  const notices = () => body.children[0]?.children ?? [];
  return {
    save,
    pick,
    finish,
    flush,
    win,
    activation,
    events,
    drawings,
    unsaved,
    pendingOpenAttr,
    suggested,
    notices,
  };
}

it.each(["cancelled", "interrupted"])(
  "marks a drawing unsaved after a %s save and keeps its file until a save completes",
  async (state) => {
    const { save, finish, drawings, notices } = editor("vectorcraft");
    save("sound.svg");
    await finish(state);
    expect(drawings.map((drawing) => drawing.dirty)).toEqual([true, false]);
    expect(notices()).toHaveLength(1);

    notices()[0]!.children[1]!.click();
    await finish("completed");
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
  save("Notes.docx", "second");
  await finish("cancelled");
  expect(notices()).toHaveLength(2);

  save("Notes.docx", "second");
  await finish("completed");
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
  expect(suggested()).toBe("Notes.docx");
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
  const { save, finish, drawings, unsaved, notices } = editor("vectorcraft");
  drawings[1]!.title = "sound.svg";
  save("sound.svg");
  await finish("cancelled");
  expect(drawings.map((drawing) => drawing.dirty)).toEqual([false, false]);
  expect(notices()).toHaveLength(1);
  expect(unsaved()).toBe(true);
});

it.each([
  ["save-then-open", "completed"],
  ["save-then-open", "cancelled"],
  ["save-then-open", "interrupted"],
  ["open-then-save", "completed"],
  ["open-then-save", "cancelled"],
  ["open-then-save", "interrupted"],
] as const)(
  "puts save first and opens the held file picker after %s (%s), then allows a second open",
  async (order, state) => {
    const { save, pick, finish, flush, events, notices, unsaved } = editor("effectcraft");
    if (order === "save-then-open") {
      save("Project.ecproj");
      pick("first");
    } else {
      pick("first");
      save("Project.ecproj");
    }
    await flush();
    expect(events).toEqual(["save:Project.ecproj"]);
    expect(unsaved()).toBe(true);

    await finish(state);
    expect(events).toEqual(["save:Project.ecproj", "open:first"]);
    if (state === "completed") {
      expect(notices()).toHaveLength(0);
      expect(unsaved()).toBe(false);
    } else {
      expect(notices()).toHaveLength(1);
      expect(unsaved()).toBe(true);
    }

    pick("second");
    await flush();
    expect(events).toEqual(["save:Project.ecproj", "open:first", "open:second"]);
  },
);

it("ends a held open as cancelled when no user gesture is active, keeps at most one, and drops on unload", async () => {
  const { save, pick, finish, flush, win, activation, events, pendingOpenAttr } =
    editor("effectcraft");
  // Non-file inputs click immediately even during a save.
  save("Project.ecproj");
  pick("checkbox", "checkbox");
  expect(events).toEqual(["save:Project.ecproj", "open:checkbox"]);

  // At most one held file picker in the same tick: a second replaces and cancels the first.
  pick("older");
  pick("newer");
  expect(events).toEqual(["save:Project.ecproj", "open:checkbox", "cancel:older"]);
  expect(pendingOpenAttr()).toBe("blob:0");

  // Without user activation when the save ends, the held request cancels cleanly instead of hanging.
  activation.isActive = false;
  await finish("completed");
  expect(events).toEqual(["save:Project.ecproj", "open:checkbox", "cancel:older", "cancel:newer"]);
  expect(pendingOpenAttr()).toBeNull();

  // A subsequent Cmd+O works normally.
  activation.isActive = true;
  pick("after");
  await flush();
  expect(events.at(-1)).toBe("open:after");

  // Unload drops any held request and clears the attribute.
  save("Second.ecproj");
  pick("before-unload");
  expect(pendingOpenAttr()).toBe("blob:1");
  win.dispatchEvent(new Event("pagehide"));
  expect(pendingOpenAttr()).toBeNull();
  await finish("completed");
  expect(events.at(-1)).toBe("save:Second.ecproj");
});

it("never blocks a later Cmd+O when an earlier save never reports a result", async () => {
  const { save, pick, flush, events, unsaved, pendingOpenAttr } = editor("effectcraft");
  // Tick 1: save starts, but Desktop never reports a download result.
  save("Stuck.ecproj");
  await flush();
  expect(unsaved()).toBe(true);
  expect(pendingOpenAttr()).toBeNull();

  // Later Cmd+O presses come from new user actions and both open cleanly while Stuck stays unsaved.
  pick("first");
  await flush();
  pick("second");
  await flush();
  expect(events).toEqual(["save:Stuck.ecproj", "open:first", "open:second"]);
  expect(unsaved()).toBe(true);
});

it("lets a later Cmd+O through while a large save is still being written without losing the save", async () => {
  const { save, pick, finish, flush, events, unsaved, notices } = editor("effectcraft");
  // Tick 1: large save starts; user chose a path and the file is still writing in the background.
  save("Large.ecproj", "big-video-project");
  await flush();
  expect(unsaved()).toBe(true);

  // Tick 2: user presses Cmd+O before the write finishes — opens right away, nothing stuck.
  pick("while-writing");
  await flush();
  expect(events).toEqual(["save:Large.ecproj", "open:while-writing"]);
  expect(unsaved()).toBe(true);

  // Tick 3: the large write finishes cleanly.
  await finish("completed");
  expect(unsaved()).toBe(false);
  expect(notices()).toHaveLength(0);
});
