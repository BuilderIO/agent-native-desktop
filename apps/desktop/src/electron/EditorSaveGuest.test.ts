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

function editor(app: string) {
  class Anchor extends FakeElement {}
  const body = new FakeElement();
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
    new URL(`t3code://${app}.artcraft.invalid/?control`),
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
      createElement: (tag: string) => (tag === "a" ? new Anchor() : new FakeElement()),
    },
  });
  const save = (name: string) => {
    const link = new Anchor();
    link.download = name;
    link.href = (links.createObjectURL as (blob: Blob) => string)(new Blob(["work"]));
    link.click();
  };
  const finish = async (state: string) => {
    win.dispatchEvent(
      new CustomEvent("agentNative.download", { detail: { url: `blob:${count - 1}`, state } }),
    );
    for (let index = 0; index < 20; index++) await Promise.resolve();
  };
  return { save, finish, drawings, notices: () => body.children };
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
