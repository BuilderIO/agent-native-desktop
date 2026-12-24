import { runtimeMods } from "@agent-native/shell/runtimeMods";
import { expect, it } from "vite-plus/test";
import { installRevision } from "./InstallRevision.ts";

it("tells two patches of the same mod apart", () => {
  const first = installRevision("excalidraw", "excalidraw:one", { patchDigest: "a" });
  expect(first).toBeTruthy();
  expect(installRevision("excalidraw", "excalidraw:one", { patchDigest: "a" })).toBe(first);
  expect(installRevision("excalidraw", "excalidraw:one", { patchDigest: "b" })).not.toBe(first);
  expect(installRevision("excalidraw", undefined)).not.toBe(first);
});

it.each(["figcraft", "opendaw", "zed", "drawdb", "memos", "immich", "blender"])(
  "knows the build it would install for %s",
  (id) => {
    expect(installRevision(id, undefined)).toMatch(/^[a-f0-9]{64}$/);
  },
);

it("answers nothing for an app or mod it cannot name exactly", () => {
  expect(installRevision("missing", undefined)).toBeUndefined();
  expect(installRevision("excalidraw", "excalidraw:missing")).toBeUndefined();
  expect(installRevision("t3", undefined)).toBeUndefined();
});

it("knows the mods that ship inside Agent-Native", () => {
  const mod = runtimeMods.theme;
  expect(mod.supports("figcraft")).toBe(true);
  expect(installRevision("figcraft", mod.id)).toBeTruthy();
  expect(installRevision("figcraft", mod.id)).not.toBe(installRevision("figcraft", undefined));
});
