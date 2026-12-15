// @effect-diagnostics nodeBuiltinImport:off -- Spawns the real stdio connector against a synthetic launcher profile.
import { type EditorSourceSpec } from "@agent-native/shell/editorSources";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeUtil from "node:util";
import { expect, it } from "vite-plus/test";
import { createEditorSourceEditions } from "../../electron/EditorSourceEditions.ts";
import { createConsentStore } from "./consentStore.ts";
import { summarizePatch } from "./editorEdition.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const cli = NodePath.join(import.meta.dirname, "cli.ts");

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

async function makeRepo(dir: string, files: Record<string, string>) {
  await NodeFSP.mkdir(dir, { recursive: true });
  await git(dir, ["init", "--quiet"]);
  for (const [rel, content] of Object.entries(files)) {
    const full = NodePath.join(dir, rel);
    await NodeFSP.mkdir(NodePath.dirname(full), { recursive: true });
    await NodeFSP.writeFile(full, content);
  }
  await git(dir, ["add", "."]);
  await git(dir, ["commit", "--quiet", "-m", "initial"]);
  return git(dir, ["rev-parse", "HEAD"]);
}

// A real Kept FigCraft edition built through the managed edition code with synthetic source and
// fake build tools, so the connector reads exactly what the app writes.
async function keepSyntheticEdition(launcherRoot: string, base: string) {
  const bin = NodePath.join(base, "bin");
  const sysroot = NodePath.join(base, "sysroot");
  await NodeFSP.mkdir(bin, { recursive: true });
  await NodeFSP.mkdir(NodePath.join(sysroot, "lib/rustlib/wasm32-unknown-unknown/lib"), {
    recursive: true,
  });
  const exe = (name: string, body: string) =>
    NodeFSP.writeFile(NodePath.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const realGit = (await execFile("which", ["git"])).stdout.trim();
  await exe("git", `exec "${realGit}" "$@"`);
  await exe(
    "rustc",
    `if [ "$1" = "--print" ]; then echo "${sysroot}"; else echo "rustc 1.100.0 (test)"; fi`,
  );
  await exe("cargo", `echo "cargo 1.100.0 (test)"`);
  await exe("trunk", `echo "trunk 0.22.2"`);
  await exe("wasm-bindgen", `echo "wasm-bindgen 0.2.129"`);
  const upstream = NodePath.join(base, "upstream");
  const fonts = NodePath.join(base, "fonts");
  const revision = await makeRepo(upstream, {
    "Cargo.toml": "[workspace]\n",
    "apps/figcraft-web/index.html": `<canvas id="figcraft_canvas"></canvas>\n`,
    "crates/ui-egui/src/menus.rs": `pub const FOOTER: &str = "Default";\n`,
  });
  const fontsRevision = await makeRepo(fonts, { "README.md": "fonts\n" });
  const spec: EditorSourceSpec = {
    kind: "rust-trunk",
    id: "figcraft",
    name: "FigCraft",
    source: upstream,
    version: "0.20.0",
    revision,
    webDir: "apps/figcraft-web",
    cargoBin: "figcraft-web",
    cargoProfile: "web-release",
    wasmBindgen: "0.2.129",
    minRustMinor: 95,
    fontsSource: fonts,
    fontsRevision,
    canvasId: "figcraft_canvas",
    editableRoots: ["apps/figcraft-web/", "crates/"],
  };
  const editions = createEditorSourceEditions(NodePath.join(launcherRoot, "editor-source"), {
    resolveSpec: (id) => (id === "figcraft" ? spec : undefined),
    env: { PATH: bin },
    buildCommand: async ({ workspace, distDir }) => {
      await NodeFSP.mkdir(distDir, { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(distDir, "index.html"),
        await NodeFSP.readFile(NodePath.join(workspace, "apps/figcraft-web/index.html"), "utf8"),
      );
    },
  });
  await editions.ensureTools("figcraft", async () => true);
  const workspace = await editions.prepare("figcraft");
  await NodeFSP.writeFile(
    NodePath.join(workspace, "crates/ui-egui/src/menus.rs"),
    `pub const FOOTER: &str = "Custom";\npub const EXTRA: &str = "Added";\n`,
  );
  await editions.preview("figcraft", await editions.diff("figcraft"));
  await editions.save("figcraft");
  return { workspace, editions };
}

async function treeDigest(dir: string) {
  const hash = NodeCrypto.createHash("sha256");
  async function visit(current: string) {
    for (const entry of (await NodeFSP.readdir(current, { withFileTypes: true })).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const full = NodePath.join(current, entry.name);
      if (entry.name === ".git") continue;
      if (entry.isDirectory()) await visit(full);
      else if (entry.isFile()) {
        hash.update(NodePath.relative(dir, full)).update(await NodeFSP.readFile(full));
      }
    }
  }
  await visit(dir);
  return hash.digest("hex");
}

function startStdioClient(args: readonly string[]) {
  const child = NodeChildProcess.spawn(process.execPath, [cli, ...args], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { PATH: process.env.PATH, HOME: NodeOS.tmpdir() },
  });
  const pending = new Map<number, (message: Record<string, any>) => void>();
  NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
    const message = JSON.parse(line) as Record<string, any>;
    pending.get(message.id)?.(message);
  });
  let nextId = 1;
  return {
    request(method: string, params: Record<string, unknown> = {}) {
      const id = nextId++;
      return new Promise<Record<string, any>>((resolve) => {
        pending.set(id, resolve);
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });
    },
    tool(name: string, args: Record<string, unknown>) {
      return this.request("tools/call", { name, arguments: args });
    },
    close() {
      child.kill();
    },
  };
}

it("summarizes changed files from a saved edition patch", () => {
  expect(
    summarizePatch(
      [
        "diff --git a/crates/a.rs b/crates/a.rs",
        "--- a/crates/a.rs",
        "+++ b/crates/a.rs",
        "@@ -1,2 +1,3 @@",
        "-old",
        "+new",
        "+more",
        " same",
        "",
      ].join("\n"),
    ),
  ).toEqual([{ path: "crates/a.rs", added: 2, removed: 1 }]);
});

it("reads a Kept editor edition over stdio only with an app-specific grant, and never changes stock or the draft", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "host-edition-"),
  );
  const launcherRoot = NodePath.join(tmp.path, "launcher");
  const consentFile = NodePath.join(tmp.path, "consent.json");
  await NodeFSP.mkdir(NodePath.join(launcherRoot, "figcraft"), { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(launcherRoot, "figcraft", "installed.json"),
    JSON.stringify({ version: "0.20.0" }),
  );
  const { workspace } = await keepSyntheticEdition(launcherRoot, tmp.path);
  // A dirty draft the connector must leave alone.
  const draft = NodePath.join(workspace, "apps/figcraft-web/index.html");
  await NodeFSP.appendFile(draft, "<!-- unsaved draft -->\n");
  const before = await treeDigest(launcherRoot);

  const consent = createConsentStore(consentFile);
  const client = startStdioClient([
    "--host",
    "claude-desktop",
    "--launcher-root",
    launcherRoot,
    "--consent-file",
    consentFile,
  ]);
  try {
    await client.request("initialize", { protocolVersion: "2025-06-18", capabilities: {} });

    const list = await client.tool("list_installed_apps", {});
    const figcraft = list.result.structuredContent.apps.find(
      (a: { id: string }) => a.id === "figcraft",
    );
    expect(figcraft.capabilities).toEqual({ readEdition: true, liveControl: false });
    expect(figcraft.consentedScopes).toEqual([]);

    // Default deny, and no edition resource is listed or readable.
    const denied = await client.tool("app_get_context", { appId: "figcraft" });
    expect(denied.result.structuredContent).toMatchObject({
      status: "needs_consent",
      requiredScope: "read",
    });
    const uris = (r: Record<string, any>) => r.result.resources.map((x: { uri: string }) => x.uri);
    expect(
      uris(await client.request("resources/list")).some((u: string) =>
        u.startsWith("agent-native://editor/"),
      ),
    ).toBe(false);

    // A wildcard grant does not opt FigCraft in.
    await consent.grant({ hostId: "claude-desktop", appId: "*", scopes: ["read", "modify"] });
    const wildcard = await client.tool("app_get_context", { appId: "figcraft" });
    expect(wildcard.result.structuredContent.status).toBe("needs_consent");
    const wildcardList = await client.tool("list_installed_apps", {});
    expect(
      wildcardList.result.structuredContent.apps.find((a: { id: string }) => a.id === "figcraft")
        .consentedScopes,
    ).toEqual([]);
    await consent.revoke("claude-desktop", "*");

    // App-specific read grant reads the verified Kept edition, not the draft.
    await consent.grant({ hostId: "claude-desktop", appId: "figcraft", scopes: ["read"] });
    const ok = await client.tool("app_get_context", { appId: "figcraft" });
    const edition = ok.result.structuredContent.edition;
    expect(edition).toMatchObject({
      appId: "figcraft",
      kind: "saved",
      version: "0.20.0",
      changedFileCount: 1,
      changedFiles: [{ path: "crates/ui-egui/src/menus.rs", added: 2, removed: 1 }],
    });
    expect(ok.result.structuredContent.unavailable).toEqual(["selection", "named_actions", "undo"]);
    expect(JSON.stringify(ok)).not.toContain("unsaved draft");

    // Resource: listed only once granted, readable at its exact URI, stale URI refused.
    const listed = uris(await client.request("resources/list"));
    expect(listed).toContain(edition.resourceUri);
    const read = await client.request("resources/read", { uri: edition.resourceUri });
    expect(JSON.parse(read.result.contents[0].text).editionId).toBe(edition.editionId);
    const stale = await client.request("resources/read", {
      uri: "agent-native://editor/figcraft/edition/edition-zzzzzz",
    });
    expect(stale.error.data.status).toBe("stale_target");
    const wrongApp = await client.request("resources/read", {
      uri: "agent-native://editor/photocraft/edition/stock",
    });
    expect(wrongApp.error.code).toBe(-32002);

    // A stale or wrong expected edition is refused; the live one is accepted.
    const staleCall = await client.tool("app_get_context", {
      appId: "figcraft",
      expectedEditionId: "edition-zzzzzz",
    });
    expect(staleCall.result.isError).toBe(true);
    expect(staleCall.result.structuredContent).toMatchObject({
      status: "stale_target",
      currentEditionId: edition.editionId,
    });
    expect(
      (
        await client.tool("app_get_context", {
          appId: "figcraft",
          expectedEditionId: edition.editionId,
        })
      ).result.structuredContent.status,
    ).toBe("ok");

    // Actions and Undo are honestly unsupported, even with modify granted.
    await consent.grant({
      hostId: "claude-desktop",
      appId: "figcraft",
      scopes: ["read", "modify"],
    });
    for (const [tool, args] of [
      ["app_run_action", { appId: "figcraft", action: "rename_layer" }],
      ["app_revert", { appId: "figcraft" }],
    ] as const) {
      const result = await client.tool(tool, args);
      expect(result.result.isError).toBe(true);
      expect(result.result.structuredContent).toMatchObject({
        status: "unsupported_capability",
        capability: "liveControl",
      });
    }

    // A tampered edition is reported as unverified, with nothing read from it.
    const editionDir = NodePath.join(launcherRoot, "editor-source", "figcraft", edition.editionId);
    await NodeFSP.appendFile(NodePath.join(editionDir, "changes.patch"), "tamper\n");
    const tampered = await client.tool("app_get_context", { appId: "figcraft" });
    expect(tampered.result.structuredContent.edition).toMatchObject({
      kind: "unverified",
      changedFileCount: 0,
    });
    await NodeFSP.writeFile(
      NodePath.join(editionDir, "changes.patch"),
      await NodeFSP.readFile(NodePath.join(editionDir, "changes.patch"), "utf8").then((t) =>
        t.replace(/tamper\n$/, ""),
      ),
    );

    // Revocation takes effect on the next call and the resource disappears.
    await consent.revoke("claude-desktop", "figcraft");
    expect(
      (await client.tool("app_get_context", { appId: "figcraft" })).result.structuredContent.status,
    ).toBe("needs_consent");
    const revokedRead = await client.request("resources/read", { uri: edition.resourceUri });
    expect(revokedRead.error.data.status).toBe("needs_consent");
    expect(uris(await client.request("resources/list")).includes(edition.resourceUri)).toBe(false);
  } finally {
    client.close();
  }
  expect(await treeDigest(launcherRoot)).toBe(before);
  expect(await NodeFSP.readFile(draft, "utf8")).toContain("unsaved draft");
});

it("reports stock when no edition has been Kept", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "host-stock-"));
  const launcherRoot = NodePath.join(tmp.path, "launcher");
  await NodeFSP.mkdir(NodePath.join(launcherRoot, "photocraft"), { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(launcherRoot, "photocraft", "installed.json"),
    JSON.stringify({ version: "0.24.6" }),
  );
  const consentFile = NodePath.join(tmp.path, "consent.json");
  await createConsentStore(consentFile).grant({
    hostId: "claude-desktop",
    appId: "photocraft",
    scopes: ["read"],
  });
  const client = startStdioClient(["--launcher-root", launcherRoot, "--consent-file", consentFile]);
  try {
    await client.request("initialize", { protocolVersion: "2025-06-18", capabilities: {} });
    const result = await client.tool("app_get_context", { appId: "photocraft" });
    expect(result.result.structuredContent.edition).toMatchObject({
      kind: "stock",
      editionId: "stock",
    });
  } finally {
    client.close();
  }
  await expect(NodeFSP.stat(NodePath.join(launcherRoot, "editor-source"))).rejects.toThrow();
});
