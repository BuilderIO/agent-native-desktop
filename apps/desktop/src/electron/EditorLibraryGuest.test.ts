import * as NodeVM from "node:vm";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { setLocale } from "gt-i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { editorLibraryScript, libraryRestoreBlocked } from "./EditorLibraryGuest.ts";

const origin = "t3code-dev://app";
const pin = artcraftCatalog.find((app) => app.id === "lightcraft")!.web!;
const entry = (id = "lightcraft", path = "/") =>
  new URL(`t3code-dev://${id}.artcraft.invalid${path}`);
const missing = () => Object.assign(new Error("missing"), { name: "NotFoundError" });

class Folder {
  files = new Map<string, Uint8Array>();
  folders = new Map<string, Folder>();
  disk: { full: boolean };
  constructor(disk: { full: boolean }) {
    this.disk = disk;
  }
  async getFileHandle(name: string, options?: { create?: boolean }) {
    if (!this.files.has(name)) {
      if (!options?.create) throw missing();
      this.files.set(name, new Uint8Array());
    }
    return {
      getFile: async () => ({ arrayBuffer: async () => this.files.get(name)!.slice().buffer }),
      createWritable: async () => ({
        write: async (bytes: Uint8Array) => {
          if (this.disk.full) throw new Error("QuotaExceededError");
          this.files.set(name, bytes.slice());
        },
        close: async () => {},
      }),
    };
  }
  async getDirectoryHandle(name: string, options?: { create?: boolean }) {
    let folder = this.folders.get(name);
    if (!folder) {
      if (!options?.create) throw missing();
      this.folders.set(name, (folder = new Folder(this.disk)));
    }
    return folder;
  }
  async removeEntry(name: string) {
    this.folders.delete(name);
  }
}

function library() {
  const root = new Folder({ full: false });
  const files = new Folder(root.disk);
  files.files.set("catalog.snap", new Uint8Array([1, 2, 3]));
  files.files.set("catalog.log", new Uint8Array([4]));
  root.folders.set("library", files);
  return root;
}

function open(root: Folder) {
  const storage = { getDirectory: async () => root };
  const status = { style: {} as Record<string, string>, textContent: "" };
  NodeVM.runInNewContext(editorLibraryScript(entry(), pin, origin).slice(8, -9), {
    navigator: { storage },
    document: { getElementById: () => status },
    console: { error() {} },
    window: { addEventListener() {} },
    TextEncoder,
    TextDecoder,
    Uint8Array,
  });
  return { storage, status };
}
const copies = (root: Folder) => [...root.folders.keys()].filter((name) => name !== "library");

it("copies the library only for LightCraft's pinned entry page", () => {
  expect(editorLibraryScript(entry(), pin, origin)).toMatch(/^<script>/);
  expect(editorLibraryScript(entry("lightcraft", "/?control"), pin, origin)).not.toBe("");
  expect(editorLibraryScript(entry("photocraft"), pin, origin)).toBe("");
  expect(editorLibraryScript(entry("lightcraft", "/worker.js"), pin, origin)).toBe("");
  expect(editorLibraryScript(entry(), { ...pin, version: "0.22.0" }, origin)).toBe("");
});

it("copies the library before LightCraft can open it, once per version", async () => {
  const root = library();
  await open(root).storage.getDirectory();
  const [copy, ...others] = copies(root);
  expect(others).toEqual([]);
  // LightCraft accepts only these names in "active-library".
  expect(copy).toMatch(/^library-[A-Za-z0-9-]{1,64}$/);
  expect([...root.folders.get(copy!)!.files]).toEqual([
    ["catalog.log", new Uint8Array([4])],
    ["catalog.snap", new Uint8Array([1, 2, 3])],
  ]);
  root.folders.get("library")!.files.set("catalog.snap", new Uint8Array([9]));
  await open(root).storage.getDirectory();
  expect(copies(root)).toEqual([copy]);
});

it.each(["", '{"version":"0.2', "null"])(
  "copies again when the marker reads %j",
  async (marker) => {
    const root = library();
    root.files.set("agent-native-library.json", new TextEncoder().encode(marker));
    await open(root).storage.getDirectory();
    expect(copies(root)).toHaveLength(1);
    await open(root).storage.getDirectory();
    expect(copies(root)).toHaveLength(1);
  },
);

it("opens a new library without a copy", async () => {
  const root = new Folder({ full: false });
  await open(root).storage.getDirectory();
  expect(root.folders.size).toBe(0);
});

it("keeps the library closed when the copy fails", async () => {
  const root = library();
  root.disk.full = true;
  const page = open(root);
  let opened = false;
  void page.storage.getDirectory().then(() => (opened = true));
  await vi.waitFor(() =>
    expect(page.status.textContent).toContain("Your photos and edits are unchanged."),
  );
  expect(opened).toBe(false);
  expect(copies(root)).toEqual([]);
  expect(root.folders.get("library")!.files.get("catalog.snap")).toEqual(new Uint8Array([1, 2, 3]));
});

/** LightCraft's page. `answer` resolves its next command, as a running LightCraft does on a frame. */
interface Node {
  id: string;
  style: object;
  textContent: string;
  disabled: boolean;
  children: Node[];
  click(): void;
  setAttribute(): void;
  addEventListener(type: string, listen: () => void): void;
  focus(): void;
  append(...nodes: Node[]): void;
  remove(): void;
}
function page() {
  const heard: ((event: { error: unknown }) => void)[] = [];
  const reload = vi.fn();
  const element = () => {
    const node: Node = {
      id: "",
      style: {},
      textContent: "",
      disabled: false,
      children: [],
      click: () => {},
      setAttribute() {},
      addEventListener: (_, listen) =>
        void (node.click = () => {
          if (!node.disabled) listen();
          // As in a browser, a button that gets disabled loses the focus.
          if (node.disabled && focused === node) focused = undefined;
        }),
      focus: () => void (focused = node.disabled ? focused : node),
      append: (...nodes) => void node.children.push(...nodes),
      remove: () => void shown.splice(0, shown.length, ...shown.filter((other) => other !== node)),
    };
    return node;
  };
  const shown: Node[] = [];
  let now = 0;
  let frame: ((now: number) => void) | undefined;
  let answer = () => {};
  let focused: Node | undefined;
  let present = true;
  const stream = { write: async () => {}, close: async () => {}, abort: async () => {} };
  const files = { createWritable: async () => stream };
  const context = NodeVM.createContext({
    navigator: {},
    document: {
      hasFocus: () => present,
      createElement: element,
      getElementById: (id: string) => shown.find((notice) => notice.id === id) ?? null,
      body: { append: (notice: Node) => shown.push(notice) },
    },
    window: { addEventListener: (_: string, listen: (typeof heard)[number]) => heard.push(listen) },
    location: { reload },
    requestAnimationFrame: (run: typeof frame) => (frame = run),
    cancelAnimationFrame: () => (frame = undefined),
    setTimeout,
    clearTimeout,
    FileSystemFileHandle: { prototype: files },
    WebAssembly,
    lightcraft: { command: () => new Promise<void>((resolve) => (answer = resolve)) },
  });
  NodeVM.runInContext(editorLibraryScript(entry(), pin, origin).slice(8, -9), context);
  const seconds = async (count: number, visible = true) => {
    for (let step = 0; step < count * 10; step++) {
      now += 100;
      const run = visible ? frame : undefined;
      if (run) frame = undefined;
      run?.(now);
      await vi.advanceTimersByTimeAsync(100);
    }
  };
  const fail = async (error: unknown = new WebAssembly.RuntimeError("unreachable")) => {
    for (const listen of heard) listen({ error });
    await seconds(0.1);
  };
  return {
    shown,
    fail,
    seconds,
    reload,
    openFile: () => files.createWritable(),
    answer: () => answer(),
    focused: () => focused,
    leave: () => void (present = false),
  };
}

type Saving = { opens: number; closes?: number; next?: number };

describe("when LightCraft crashes", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("says so once, without naming a cause it can't know", async () => {
    const { shown, fail, seconds } = page();
    await fail();
    await seconds(5);
    await fail();
    await seconds(5);
    expect(shown).toHaveLength(1);
    const [text, reopen] = shown[0]!.children;
    expect(text!.textContent).toMatch(
      /^LightCraft stopped responding\. Recent unsaved changes may be lost\./,
    );
    expect(text!.textContent).not.toContain("memory");
    expect(reopen).toMatchObject({ id: "lightcraft_reopen", textContent: "Reopen LightCraft" });
  });

  it("stays quiet while LightCraft still runs, and after other errors", async () => {
    const { shown, fail, seconds, answer } = page();
    await fail();
    answer();
    await seconds(5);
    await fail(new Error("unreachable"));
    await fail(null);
    await fail(new WebAssembly.RuntimeError("memory access out of bounds"));
    await seconds(5);
    expect(shown).toEqual([]);
  });

  it("doesn't count hidden time, and a late answer takes the message away", async () => {
    const { shown, fail, seconds, answer } = page();
    await fail();
    await seconds(60, false);
    await seconds(1);
    expect(shown).toEqual([]);
    await seconds(5);
    expect(shown).toHaveLength(1);
    answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(shown).toEqual([]);
  });

  it("reopens by itself only when nothing is being saved", async () => {
    const { shown, fail, seconds, reload } = page();
    await fail();
    await seconds(5);
    const reopen = shown[0]!.children[1]!;
    reopen.click();
    reopen.click();
    await seconds(3);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  // Between two files LightCraft has none open for a while, and a short write fits between two looks.
  it.each([
    ["a file that never closes", { opens: 0 }],
    ["a second file 600 ms after the first one closed", { opens: 0, closes: 0.3, next: 0.9 }],
    ["one short write after the click", { opens: 0.61, closes: 0.61 }],
  ])("leaves reloading to the person after %s", async (_, { opens, closes, next }: Saving) => {
    const { shown, fail, seconds, reload, openFile, focused } = page();
    await fail();
    await seconds(5);
    let file = opens === 0 ? await openFile() : undefined;
    const reopen = shown[0]!.children[1]!;
    reopen.click();
    if (opens) {
      await seconds(opens);
      file = await openFile();
    }
    if (closes !== undefined) {
      await seconds(closes - opens);
      await file!.close();
    }
    if (next) {
      await seconds(next - closes!);
      await openFile();
    }
    await seconds(60);
    expect(reload).not.toHaveBeenCalled();
    expect(shown[0]!.children[0]!.textContent).toContain("recent unsaved changes may be lost");
    expect(reopen.textContent).toBe("Reopen anyway");
    expect(focused()).toBe(reopen);
    reopen.click();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("takes the keyboard focus only while the person is in LightCraft", async () => {
    const { shown, fail, seconds, focused } = page();
    await fail();
    await seconds(5);
    expect(focused()).toBe(shown[0]!.children[1]);

    const elsewhere = page();
    elsewhere.leave();
    await elsewhere.fail();
    await elsewhere.seconds(5);
    expect(elsewhere.shown).toHaveLength(1);
    expect(elsewhere.focused()).toBeUndefined();
  });

  it("leaves the keyboard focus alone when the person has gone elsewhere after the click", async () => {
    const { shown, fail, seconds, openFile, focused, leave } = page();
    await fail();
    await seconds(5);
    await openFile();
    const reopen = shown[0]!.children[1]!;
    reopen.click();
    leave();
    await seconds(5);
    expect(reopen).toMatchObject({ textContent: "Reopen anyway", disabled: false });
    expect(focused()).toBeUndefined();
  });

  it("doesn't reopen a LightCraft that answers after the click", async () => {
    const { shown, fail, seconds, reload, answer } = page();
    await fail();
    await seconds(5);
    shown[0]!.children[1]!.click();
    await seconds(1);
    answer();
    await seconds(10);
    expect(shown).toEqual([]);
    expect(reload).not.toHaveBeenCalled();
  });
});

it("shows the message in the app's language, where the button does the same", async () => {
  vi.useFakeTimers();
  await setLocale("de");
  try {
    const { shown, fail, seconds, reload, openFile } = page();
    await openFile();
    await fail();
    await seconds(5);
    const [text, reopen] = shown[0]!.children;
    expect(text!.textContent).toMatch(/^LightCraft reagiert nicht mehr\./);
    reopen!.click();
    await seconds(3);
    expect(reload).not.toHaveBeenCalled();
    expect(reopen!.textContent).toBe("Trotzdem erneut öffnen");
    reopen!.click();
    expect(reload).toHaveBeenCalledTimes(1);
  } finally {
    await setLocale("en");
    vi.useRealTimers();
  }
});

it("offers no LightCraft version that can't read the updated library", () => {
  expect(libraryRestoreBlocked("lightcraft", "0.23.0", "0.22.0")).toContain("0.22.0");
  expect(libraryRestoreBlocked("lightcraft", "0.24.0", "0.23.0")).toBeUndefined();
  expect(libraryRestoreBlocked("lightcraft", "0.22.0", "0.21.0")).toBeUndefined();
  expect(libraryRestoreBlocked("photocraft", "0.23.0", "0.22.0")).toBeUndefined();
});
