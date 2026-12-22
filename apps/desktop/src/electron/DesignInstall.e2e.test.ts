// oxlint-disable effecttsgo/node-builtin-import -- Isolated real builds of upstream editors.
import { editorSourceById } from "@agent-native/shell/editorSources";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeOS from "node:os";
import { expect, it } from "vite-plus/test";
import { createEditorSourceEditions } from "./EditorSourceEditions.ts";

const id = process.env.DESIGN_E2E_APP;
const source = process.env.DESIGN_E2E_SOURCE;
// oxlint-disable-next-line t3code/no-test-timeout-or-unreasoned-skip -- Opt-in checkout and toolchain builds can take minutes.
it.skipIf(!id || !source)(
  "builds the pinned editor, installs its source mods, and restores the original",
  { timeout: 3600000 },
  async () => {
    if (!id || !source) throw new Error("Missing local source.");
    const spec = editorSourceById(id)!;
    await using tmp = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "design-install-"),
    );
    const editions = createEditorSourceEditions(tmp.path, {
      preparePresenton: async (workspace, node) => {
        const { preparePresenton } = await import("./PresentonRuntime.ts");
        await preparePresenton(workspace, NodePath.join(tmp.path, "backend"), node);
      },
      resolveSpec: (app) => (app === id ? { ...spec, source } : undefined),
      basePatchesDir: () =>
        NodePath.resolve(import.meta.dirname, "../../../../agent-native/upstream/mods", id),
    });
    expect(await editions.reviewedIds()).toContain(id);
    await editions.ensureTools(id, async () => true);
    await editions.installBase(id);
    const first = await editions.activeDist(id);
    expect(first).toBeDefined();
    if (id === "opendesign") {
      const { createOpenDesignRuntime, openDesignRequestGate } =
        await import("./OpenDesignRuntime.ts");
      const runtime = createOpenDesignRuntime(NodePath.join(tmp.path, "projects"));
      const origin = "t3code://opendesign.artcraft.invalid";
      const context = await editions.runtimeContext(id);
      if (!context) throw new Error("Expected an active OpenDesign workspace.");
      const request = async (path: string, body?: object) => {
        const url = origin + path;
        const method = body ? "POST" : "GET";
        const headers = openDesignRequestGate.stamp({
          url,
          method,
          frame: { url: origin + "/" },
          requestHeaders: { "Content-Type": "application/json" },
        });
        const response = await runtime.handle(
          new Request(url, { method, headers, body: body ? JSON.stringify(body) : null }),
          { ...context, origin },
        );
        expect(response.status, path).toBe(200);
        return response.json();
      };
      try {
        const result = await request("/api/agents");
        const agents = result.agents ?? result;
        expect(agents.length).toBeGreaterThan(0);
        expect(agents.filter((agent: { available: boolean }) => agent.available)).toHaveLength(0);
        await request("/api/projects", { name: "Local demo", id: "design-qa" });
        await runtime.stop();
        expect((await request("/api/projects")).projects).toContainEqual(
          expect.objectContaining({ name: "Local demo" }),
        );
      } finally {
        await runtime.stop();
      }
    }
    const entryFile = id === "presenton" ? "server.js" : "index.html";
    const entryHtml = async () =>
      NodeFSP.readFile(NodePath.join((await editions.activeDist(id))!.dir, entryFile), "utf8");
    const original = await entryHtml();
    expect(original).toMatch(id === "presenton" ? /next/i : /<html/i);
    const entry = await editions.batchPatch(id, spec.reviewedPatchSha256);
    expect(entry).toBeDefined();
    const patches = [
      { id: id + ":" + spec.reviewedPatchSha256, name: "Primary", patch: entry!.text },
    ];
    const signal = new AbortController().signal;
    await editions.applyReviewed(id, { operation: "install", patches, signal });
    expect((await editions.activeDist(id))?.id).not.toBe(first!.id);
    expect((await editions.batchPatch(id, spec.reviewedPatchSha256))?.installed).toBe(true);
    const paired = ["actual-budget", "pireel", "opendesign", "presenton"].includes(id);
    const companion = paired ? spec.additionalReviewedPatches?.[0] : undefined;
    const secondary = companion && (await editions.batchPatch(id, companion.sha256));
    const second = companion &&
      secondary && {
        id: id + ":" + companion.sha256,
        name: companion.name,
        patch: secondary.text,
      };
    if (paired) expect(second).toBeDefined();
    if (second && companion) {
      await editions.applyReviewed(id, { operation: "install", patches: [second], signal });
      expect((await editions.batchPatch(id, spec.reviewedPatchSha256))?.installed).toBe(true);
      expect((await editions.batchPatch(id, companion.sha256))?.installed).toBe(true);
    }
    await editions.applyReviewed(id, { operation: "remove", patches, signal });
    if (second && companion) {
      expect((await editions.batchPatch(id, spec.reviewedPatchSha256))?.installed).toBe(false);
      expect((await editions.batchPatch(id, companion.sha256))?.installed).toBe(true);
      await editions.applyReviewed(id, { operation: "remove", patches: [second], signal });
      expect((await editions.batchPatch(id, companion.sha256))?.installed).toBe(false);
    }
    expect((await editions.batchPatch(id, spec.reviewedPatchSha256))?.installed).toBe(false);
    expect(await entryHtml()).toMatch(id === "presenton" ? /next/i : /<html/i);
  },
);
