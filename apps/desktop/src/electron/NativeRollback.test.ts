// oxlint-disable effecttsgo/node-builtin-import -- Verify native edition discard guards without touching real profiles.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { createNativeEditions } from "./NativeRollback.ts";

async function fixture(options: {
  porcelain?: () => string;
  diff?: () => string;
  checkoutReady?: boolean;
}) {
  const base = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "native-editions-"));
  const editionsDir = NodePath.join(base, "editions");
  const statePath = NodePath.join(base, "editions.json");
  const gitCalls: string[][] = [];
  const git = vi.fn(async (args: readonly string[]) => {
    gitCalls.push([...args]);
    if (args.includes("status")) return options.porcelain?.() ?? "";
    return "";
  });
  const editions = createNativeEditions({
    base,
    editionsDir,
    statePath,
    product: "Sample",
    commitMessage: "Saved Sample edition",
    checkoutReady: async () => options.checkoutReady ?? true,
    diff: async () => options.diff?.() ?? "",
    git,
  });
  return {
    base,
    editionsDir,
    statePath,
    gitCalls,
    editions,
    [Symbol.asyncDispose]: () => NodeFSP.rm(base, { recursive: true, force: true }),
  };
}

it("skips git reset and git clean when discarding a clean checkout", async () => {
  await using env = await fixture({ porcelain: () => "" });
  await env.editions.discard();
  expect(env.gitCalls.some((args) => args[0] === "reset" || args[0] === "clean")).toBe(false);
});

it("runs only git reset for tracked edits and only git clean for untracked files", async () => {
  let state = " M file.ts\n";
  await using tracked = await fixture({
    porcelain: () => {
      const current = state;
      if (tracked.gitCalls.some((args) => args[0] === "reset")) state = "";
      return current;
    },
  });
  await tracked.editions.discard();
  expect(tracked.gitCalls.some((args) => args[0] === "reset")).toBe(true);
  expect(tracked.gitCalls.some((args) => args[0] === "clean")).toBe(false);

  await using untracked = await fixture({ porcelain: () => "?? new.ts\n" });
  await untracked.editions.discard();
  expect(untracked.gitCalls.some((args) => args[0] === "reset")).toBe(false);
  expect(untracked.gitCalls.some((args) => args[0] === "clean")).toBe(true);
});

it("refuses discard when a reviewed patch no longer matches, without touching git or preview", async () => {
  await using env = await fixture({
    porcelain: () => " M file.ts\n",
    diff: () => "diff --git a/file.ts b/file.ts\n+new\n",
  });
  await env.editions.writeEditions({
    active: null,
    previous: null,
    preview: "preview-id",
    previewDigest: "digest",
    commits: {},
  });
  await expect(env.editions.discard("stale-patch")).rejects.toThrow(/moved after review/);
  expect(env.gitCalls).toEqual([]);
  expect((await env.editions.readEditions()).preview).toBe("preview-id");
});
