// @effect-diagnostics nodeBuiltinImport:off -- Exercise a real sparse Git checkout, base patches and the install transaction.
import type { EditorSourceSpec } from "@agent-native/shell/editorSources";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { expect, it } from "vite-plus/test";
import { createEditorSourceEditions } from "./EditorSourceEditions.ts";
import { createLauncherPackages } from "./LauncherPackages.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);

async function git(cwd: string, args: string[]) {
  const { stdout } = await execFile("git", args, {
    cwd,
    env: {
      PATH: process.env.PATH,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@localhost",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@localhost",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  });
  return stdout.trim();
}

it("installs the stock PostHog build from a sparse MIT-only checkout with base patches applied", async () => {
  const base = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "posthog-edition-"));
  try {
    const upstream = NodePath.join(base, "upstream");
    const files: Record<string, string> = {
      "frontend/src/index.html": "<body>root cloud</body>\n",
      "frontend/build.mjs": "// build\n",
      "frontend/src/lib/oauth.ts": 'export const CLIENT = "first-party";\n',
      "ee/enterprise.ts": "export const PAID = true;\n",
      LICENSE: "MIT\n",
    };
    await NodeFSP.mkdir(upstream, { recursive: true });
    await git(upstream, ["init", "--quiet"]);
    for (const [rel, content] of Object.entries(files)) {
      const full = NodePath.join(upstream, rel);
      await NodeFSP.mkdir(NodePath.dirname(full), { recursive: true });
      await NodeFSP.writeFile(full, content);
    }
    await git(upstream, ["add", "."]);
    await git(upstream, ["commit", "--quiet", "-m", "initial"]);
    const revision = await git(upstream, ["rev-parse", "HEAD"]);

    const patches = NodePath.join(base, "patches");
    await NodeFSP.mkdir(patches);
    await NodeFSP.writeFile(
      NodePath.join(patches, "001-standalone.patch"),
      [
        "diff --git a/frontend/src/index.html b/frontend/src/index.html",
        "--- a/frontend/src/index.html",
        "+++ b/frontend/src/index.html",
        "@@ -1 +1 @@",
        "-<body>root cloud</body>",
        "+<body>root standalone</body>",
        "",
      ].join("\n"),
    );

    const spec: EditorSourceSpec = {
      kind: "pnpm-esbuild",
      id: "posthog",
      name: "PostHog",
      source: upstream,
      version: "0.0.0",
      revision,
      webDir: "frontend",
      nodeMajor: 26,
      pnpmVersion: "11.28.5",
      entryMarker: "root",
      editableRoots: ["frontend/src/", "frontend/build.mjs"],
      sparseRules: ["/*", "!/ee/"],
      installFilters: ["@posthog/frontend..."],
      workspacePrereqs: [],
      build: { program: "node", args: ["build.mjs"] },
      distDir: "dist",
    };
    const built: string[] = [];
    const editions = createEditorSourceEditions(NodePath.join(base, "store"), {
      resolveSpec: (id) => (id === "posthog" ? spec : undefined),
      basePatchesDir: (id) => (id === "posthog" ? patches : undefined),
      buildCommand: async ({ workspace, distDir }) => {
        built.push(workspace);
        expect(await NodeFSP.stat(NodePath.join(workspace, "ee")).catch(() => undefined)).toBe(
          undefined,
        );
        await NodeFSP.mkdir(distDir, { recursive: true });
        await NodeFSP.writeFile(NodePath.join(distDir, "index.js"), "original");
        await NodeFSP.writeFile(
          NodePath.join(distDir, "index.html"),
          await NodeFSP.readFile(NodePath.join(workspace, "frontend/src/index.html"), "utf8"),
        );
      },
    });

    await editions.ensureTools("posthog", async () => true);
    await editions.installBase("posthog");
    // Parallel boot requests must share the scan even before the first asset is ready.
    const requests = await Promise.all(
      Array.from({ length: 12 }, () => editions.activeDist("posthog")),
    );
    const active = requests[0];
    expect(active?.verifyAsset).toBeTypeOf("function");
    for (const result of requests) expect(result?.verifyAsset).toBe(active?.verifyAsset);
    expect(built).toHaveLength(1);
    expect(active?.dir).toBeTruthy();
    expect(await NodeFSP.readFile(NodePath.join(active!.dir, "index.html"), "utf8")).toContain(
      "standalone",
    );
    const packages = createLauncherPackages(base, "t3code-dev://app", [], Date.now, {
      resolveEdition: (id) => editions.activeDist(id),
    });
    const serve = (path: string) =>
      packages.serve(new Request("t3code-dev://posthog.artcraft.invalid" + path));
    try {
      expect(await (await serve("/static/index.js")).text()).toBe("original");
      const entry = NodePath.join(active!.dir, "index.js");
      await NodeFSP.writeFile(entry, "modified");
      expect((await serve("/static/index.js")).status).toBe(404);
      // A mismatch evicts the manifest. A new scan rejects the whole edition until repaired.
      expect(await editions.activeDist("posthog")).toBeUndefined();
      await NodeFSP.writeFile(entry, "original");
      expect((await serve("/")).status).toBe(200);
      await NodeFSP.writeFile(NodePath.join(active!.dir, "extra.js"), "extra");
      expect((await serve("/static/extra.js")).status).toBe(404);
    } finally {
      packages.close();
    }
  } finally {
    await NodeFSP.rm(base, { recursive: true, force: true });
  }
});
