// @effect-diagnostics nodeBuiltinImport:off -- Run the JS added by each pinned source patch.
import * as NodeFS from "node:fs";
import * as NodeVM from "node:vm";
import { expect, it, vi } from "vite-plus/test";

function editor(id: string) {
  const patch = NodeFS.readFileSync(
    new URL(`../../../../agent-native/mods/${id}/001-native.patch`, import.meta.url),
    "utf8",
  );
  const script = patch
    .split(`+++ b/apps/${id}-web/agent-native.js\n`)[1]!
    .split("\ndiff --git")[0]!
    .split("\n")
    .filter((line) => line.startsWith("+"))
    .map((line) => line.slice(1))
    .join("\n");
  const win = new EventTarget();
  let now = 0;
  const clicked: string[] = [];
  const revokeObjectURL = vi.fn();
  NodeVM.runInNewContext(script, {
    window: win,
    location: { search: "" },
    crypto,
    Blob,
    performance: { now: () => now },
    URL: { createObjectURL: () => "blob:" + clicked.length, revokeObjectURL },
    document: {
      body: { append() {} },
      createElement: () => ({
        href: "",
        click() {
          clicked.push(this.href);
        },
        remove() {},
      }),
    },
  });
  const api = (
    win as EventTarget & {
      agentNative: {
        saveDocument: (name: string, data: Uint8Array) => boolean;
        saveResult: () => string;
      };
    }
  ).agentNative;
  return {
    begin: () => api.saveDocument("same-name", new Uint8Array([42])),
    result: api.saveResult,
    done: (url: string, state: string) =>
      win.dispatchEvent(new CustomEvent("agentNative.download", { detail: { url, state } })),
    expire: () => {
      now += 301000;
    },
    clicked,
    revokeObjectURL,
  };
}

const editors = ["figcraft", "photocraft"];
it.each(editors)(
  `%s waits for a matching write, handles cancel and failure, and accepts a retry`,
  (id) => {
    const e = editor(id);
    for (const state of ["cancelled", "interrupted", "completed"]) {
      expect(e.begin()).toBe(true);
      expect(e.begin()).toBe(false);
      e.done(e.clicked.at(-2) ?? "blob:export", "completed");
      const url = e.clicked.at(-1)!;
      e.done(url, "progressing");
      expect(e.result()).toBe("");
      e.done(url, state);
      e.done(url, "completed");
      expect(e.result()).toBe(state);
      expect(e.revokeObjectURL).toHaveBeenCalledWith(url);
    }
    expect(e.clicked).toHaveLength(3);
  },
);

it.each(editors)(`%s fails closed without a host and ignores late success`, (id) => {
  const e = editor(id);
  expect(e.begin()).toBe(true);
  e.expire();
  expect(e.result()).toBe("interrupted");
  expect(e.begin()).toBe(true);
  e.done(e.clicked[0]!, "completed");
  expect(e.result()).toBe("");
});
