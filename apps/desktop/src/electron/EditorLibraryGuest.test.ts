import * as NodeVM from "node:vm";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { expect, it, vi } from "vite-plus/test";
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

it("offers no LightCraft version that can't read the updated library", () => {
  expect(libraryRestoreBlocked("lightcraft", "0.23.0", "0.22.0")).toContain("0.22.0");
  expect(libraryRestoreBlocked("lightcraft", "0.24.0", "0.23.0")).toBeUndefined();
  expect(libraryRestoreBlocked("lightcraft", "0.22.0", "0.21.0")).toBeUndefined();
  expect(libraryRestoreBlocked("photocraft", "0.23.0", "0.22.0")).toBeUndefined();
});
