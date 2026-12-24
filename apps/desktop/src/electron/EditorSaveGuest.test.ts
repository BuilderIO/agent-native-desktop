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

function editor(app: string) {
  class Anchor extends FakeElement {}
  const body = new FakeElement();
  const marks = new Set<string>();
  const made: Anchor[] = [];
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
    URL: links,
    Blob,
    HTMLElement: FakeElement,
    HTMLAnchorElement: Anchor,
    document: {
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
    link.href = (links.createObjectURL as (blob: Blob) => string)(new Work(contents));
    link.click();
  };
  const finish = async (state: string) => {
    win.dispatchEvent(
      new CustomEvent("agentNative.download", { detail: { url: `blob:${count - 1}`, state } }),
    );
    for (let index = 0; index < 20; index++) await Promise.resolve();
  };
  const unsaved = () => marks.has("data-agent-native-not-saved");
  const suggested = () => made.at(-1)?.download;
  const notices = () => body.children[0]?.children ?? [];
  return { save, finish, drawings, unsaved, suggested, notices };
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
  expect(suggested()).toBe("Notes (earlier).docx");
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
  expect(suggested()).toBe("Notes (earlier).docx");
});
