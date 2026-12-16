// @effect-diagnostics nodeBuiltinImport:off -- Reads the shipped Univer patches from the repository.
import {
  editorSourceById,
  editorSourceSpecs,
  isPnpmEditorSource,
  univerEditorSpec,
  univerStoreEnabled,
} from "@agent-native/shell/editorSources";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { validEditorPatch } from "./EditorSourceEditions.ts";

const root = NodePath.resolve(import.meta.dirname, "../../../../agent-native/mods/univer");
const read = (...parts: string[]) => NodeFS.readFileSync(NodePath.join(root, ...parts), "utf8");

describe("Univer source edition", () => {
  it("stays out of the Store until it is enabled", () => {
    expect(univerStoreEnabled).toBe(false);
    expect(editorSourceById("univer")).toBeUndefined();
    expect(editorSourceSpecs.some((spec) => spec.id === "univer")).toBe(false);
  });

  it("pins a build that only needs the examples workspace and writes to dist", () => {
    expect(isPnpmEditorSource(univerEditorSpec)).toBe(true);
    expect(univerEditorSpec.installFilters).toEqual(["univer-examples..."]);
    expect(univerEditorSpec.workspacePrereqs).toEqual([]);
    expect(univerEditorSpec.build.program).toBe("pnpm");
    expect(univerEditorSpec.distDir).toBe("dist");
    expect(univerEditorSpec.sparseRules).toBeUndefined();
    expect(univerEditorSpec.revision).toMatch(/^[a-f0-9]{40}$/);
  });

  it("keeps the PostHog build exactly as it was", () => {
    const posthog = editorSourceById("posthog");
    if (!posthog || posthog.kind !== "pnpm-esbuild") throw new Error("PostHog spec is missing.");
    expect(posthog.installFilters).toEqual(["@posthog/frontend..."]);
    expect(posthog.build).toEqual({ program: "node", args: ["build.mjs"] });
    expect(posthog.distDir).toBe("dist");
    expect(posthog.workspacePrereqs).toHaveLength(2);
  });

  it("ships a base patch and two reviewed mods that pass validation and match their digests", () => {
    const base = read("001-local.patch");
    expect(validEditorPatch(univerEditorSpec, base, "base")).toBe(true);

    const ask = read("reviewed", `${univerEditorSpec.revision}.patch`);
    expect(NodeCrypto.hash("sha256", ask)).toBe(univerEditorSpec.reviewedPatchSha256);
    expect(validEditorPatch(univerEditorSpec, ask)).toBe(true);

    for (const { sha256 } of univerEditorSpec.additionalReviewedPatches ?? []) {
      const text = read("reviewed", `${sha256}.patch`);
      expect(NodeCrypto.hash("sha256", text)).toBe(sha256);
      expect(validEditorPatch(univerEditorSpec, text)).toBe(true);
    }
  });

  it("never reaches a server, and the formula helper never reads cell contents", () => {
    const patches = [
      read("001-local.patch"),
      read("reviewed", `${univerEditorSpec.revision}.patch`),
      ...(univerEditorSpec.additionalReviewedPatches ?? []).map(({ sha256 }) =>
        read("reviewed", `${sha256}.patch`),
      ),
    ].join("\n");
    expect(patches).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket|sendBeacon|https?:\/\//);

    const formulas = read("reviewed", `${univerEditorSpec.additionalReviewedPatches![0]!.sha256}.patch`);
    expect(formulas).not.toMatch(/getValues|getDisplayValues|getFormulas|getCellData/);
  });
});
