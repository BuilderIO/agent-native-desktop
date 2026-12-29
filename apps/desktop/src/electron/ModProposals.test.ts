// oxlint-disable effecttsgo/node-builtin-import -- Exercise real Git checkouts, saved history across sessions and proposal files in disposable directories.
// oxlint-disable effecttsgo/global-date -- History entries need explicit, increasing save times.
import { type EditorSourceSpec } from "@agent-native/shell/editorSources";
import { t3Guest } from "@agent-native/shell/t3Guest";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { expect, it, vi } from "vite-plus/test";
import { createEditorSourceEditions } from "./EditorSourceEditions.ts";
import { buildModZip, canonicalModBundle } from "./ModRepository.ts";
import { previewModZip } from "./ModGitHubSource.ts";
import { createModReview, proposalHash } from "./CommunityModReview.ts";
import { createModHistory, readModProposal } from "./ModProposals.ts";
import { createSourceEditions } from "./SourceEditions.ts";

const fixture = vi.hoisted(() => ({ origin: "" }));
vi.mock("./T3BuildTools.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./T3BuildTools.ts")>()),
  createT3BuildTools: (_root: string, env: NodeJS.ProcessEnv) => ({
    ensure: async () => {},
    hasGit: async () => true,
    command: async (program: string) => ({
      program: program === "pnpm" ? NodePath.join(fixture.origin, "fixture-pnpm") : program,
      env,
    }),
  }),
}));
// Ends an operation for good at a chosen write, as quitting the app there would: nothing after it
// runs, not even error handling.
const cut = vi.hoisted(() => ({
  files: undefined as (() => void) | undefined,
  mark: undefined as (() => void) | undefined,
}));
vi.mock("node:child_process", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:child_process")>();
  const { promisify } = await import("node:util");
  const remote = "https://github.com/pingdotgg/t3code.git";
  function execFile(
    command: string,
    args: string[],
    options: NodeChildProcess.ExecFileOptionsWithStringEncoding,
    callback: (
      error: NodeChildProcess.ExecFileException | null,
      stdout: string,
      stderr: string,
    ) => void,
  ) {
    const translated =
      command !== "git" ? args : args.map((arg) => (arg === remote ? fixture.origin : arg));
    if (command === "git" && args.includes("fetch") && !args.includes(remote)) {
      options = { ...options, env: { ...options.env, GIT_EXEC_PATH: fixture.origin } };
    }
    const landed = cut.files;
    if (landed && command.endsWith("git") && args[2] === "apply" && !args.includes("--cached")) {
      cut.files = undefined;
      return real.execFile(command, translated, options, () => landed());
    }
    return real.execFile(command, translated, options, callback);
  }
  Object.defineProperty(execFile, promisify.custom, {
    value: (real.execFile as unknown as Record<symbol, unknown>)[promisify.custom],
  });
  // Build tools run through spawn: the same remote, and a quit once the files land, which the
  // caller never hears about.
  function spawn(command: string, args: string[], options: NodeChildProcess.SpawnOptions) {
    const translated =
      command !== "git" ? args : args.map((arg) => (arg === remote ? fixture.origin : arg));
    if (command === "git" && args.includes("fetch") && !args.includes(remote)) {
      options = { ...options, env: { ...options.env, GIT_EXEC_PATH: fixture.origin } };
    }
    const child = real.spawn(command, translated, options);
    const landed = cut.files;
    if (landed && command.endsWith("git") && args[2] === "apply" && !args.includes("--cached")) {
      cut.files = undefined;
      child.on("close", () => landed());
      const on = child.on.bind(child);
      child.on = ((event: string, listener: (...values: unknown[]) => void) =>
        event === "close" ? child : on(event, listener)) as typeof child.on;
    }
    return child;
  }
  return { ...real, execFile, spawn };
});

// Set to end a Keep at the saved-version commit, as quitting the app there would.
const quit = vi.hoisted(() => ({ at: undefined as "before" | "after" | undefined }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    async writeFile(...args: Parameters<typeof real.writeFile>) {
      await real.writeFile(...args);
      const landed = String(args[0]).endsWith("history/staged") ? cut.mark : undefined;
      if (landed) {
        cut.mark = undefined;
        landed();
        await new Promise<never>(() => {});
      }
    },
    async rename(from: string, to: string) {
      const at = to.endsWith("editions.json") ? quit.at : undefined;
      if (at) quit.at = undefined;
      if (at === "before") throw new Error("quit");
      await real.rename(from, to);
      if (at === "after") throw new Error("quit");
    },
  };
});

const guestVersion = t3Guest.version;

async function git(cwd: string, args: string[]) {
  return NodeChildProcess.execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@localhost",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@localhost",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  }).trim();
}

async function makeFixtureRepo(dir: string, files: Record<string, string>) {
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

function chunk(type: string, data: Buffer) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.byteLength);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(NodeZlib.crc32(body));
  return Buffer.concat([length, body, crc]);
}

function png(seed: number, extra: Buffer[] = []) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(64, 0);
  header.writeUInt32BE(64, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const pixels = Buffer.alloc(64 * (1 + 64 * 3), seed);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    ...extra,
    chunk("IDAT", NodeZlib.deflateSync(pixels)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function webText(title = "Stock", subtitle = "Sub") {
  return `pub const TITLE: &str = "${title}";\npub const SUBTITLE: &str = "${subtitle}";\n`;
}

function quitAt(point: keyof typeof cut, operation: () => Promise<unknown>) {
  const reached = new Promise<void>((resolve) => (cut[point] = resolve));
  operation().catch(() => {});
  return reached;
}

const theirTitle = [
  "diff --git a/apps/figcraft-web/src/web.rs b/apps/figcraft-web/src/web.rs",
  "--- a/apps/figcraft-web/src/web.rs",
  "+++ b/apps/figcraft-web/src/web.rs",
  "@@ -1,2 +1,2 @@",
  `-pub const TITLE: &str = "Stock";`,
  `+pub const TITLE: &str = "Their change";`,
  ` pub const SUBTITLE: &str = "Sub";`,
  "",
].join("\n");

const theirCard = [
  "diff --git a/apps/web/src/theme.css b/apps/web/src/theme.css",
  "--- a/apps/web/src/theme.css",
  "+++ b/apps/web/src/theme.css",
  "@@ -1 +1 @@",
  "-.card {}",
  "+.card { top: 0 }",
  "",
].join("\n");

const theirMod = <A extends "figcraft" | "t3">(app: A, base: string, patch: string) => ({
  version: 1 as const,
  app,
  base,
  appVersion: app === "t3" ? guestVersion : "0.20.0",
  name: "Their mod",
  instructions: "Changes one line.",
  patch,
});

const install = (patch: string) => ({
  operation: "install" as const,
  patches: [{ id: "theirs", name: "Their mod", patch }],
  signal: new AbortController().signal,
});

async function editorHarness(basePath: string) {
  const upstreamDir = NodePath.join(basePath, "upstream");
  const fontsDir = NodePath.join(basePath, "fonts");
  const patchesDir = NodePath.join(basePath, "patches");
  const binDir = NodePath.join(basePath, "bin");
  const sysroot = NodePath.join(basePath, "sysroot");
  await NodeFSP.mkdir(binDir, { recursive: true });
  await NodeFSP.mkdir(NodePath.join(sysroot, "lib/rustlib/wasm32-unknown-unknown/lib"), {
    recursive: true,
  });
  // Direct sysroot binaries delegate to the PATH fakes below, mirroring a real toolchain
  // sysroot whose bin/rustc and bin/cargo are the binaries builds actually run.
  await NodeFSP.mkdir(NodePath.join(sysroot, "bin"), { recursive: true });
  for (const name of ["rustc", "cargo"]) {
    await NodeFSP.writeFile(
      NodePath.join(sysroot, "bin", name),
      `#!/bin/sh\nexec "${NodePath.join(binDir, name)}" "$@"\n`,
      { mode: 0o755 },
    );
  }
  const writeExe = (name: string, script: string) =>
    NodeFSP.writeFile(NodePath.join(binDir, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  const realGit = NodeChildProcess.execFileSync("which", ["git"], { encoding: "utf8" }).trim();
  await writeExe("git", `exec "${realGit}" "$@"`);
  await writeExe(
    "rustc",
    `if [ "$1" = "--print" ]; then echo "${sysroot}"; else echo "rustc 1.101.0 (test)"; fi`,
  );
  await writeExe("cargo", `echo "cargo 1.101.0 (test)"`);
  await writeExe("trunk", `echo "trunk 0.22.2"`);
  await writeExe("wasm-bindgen", `echo "wasm-bindgen 0.2.129"`);

  const revision = await makeFixtureRepo(upstreamDir, {
    "Cargo.toml": "[workspace]\n",
    "apps/figcraft-web/index.html": `<!doctype html><body><canvas id="figcraft_canvas"></canvas></body>\n`,
    "apps/figcraft-web/src/locales/en.json": labels(),
    "apps/figcraft-web/src/web.rs": webText(),
    "crates/ui-egui/src/menus.rs": `pub const MENU: &str = "Copy";\npub const FOOTER: &str = "Default";\n`,
  });
  const fontsRevision = await makeFixtureRepo(fontsDir, { "README.md": "fonts\n" });
  await NodeFSP.mkdir(patchesDir, { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(patchesDir, "001-native.patch"),
    [
      "diff --git a/crates/ui-egui/src/menus.rs b/crates/ui-egui/src/menus.rs",
      "--- a/crates/ui-egui/src/menus.rs",
      "+++ b/crates/ui-egui/src/menus.rs",
      "@@ -1,2 +1,2 @@",
      `-pub const MENU: &str = "Copy";`,
      `+pub const MENU: &str = "Edit copy in PhotoCraft";`,
      ` pub const FOOTER: &str = "Default";`,
      "",
    ].join("\n"),
  );
  const resolveSpec = (id: string): EditorSourceSpec | undefined =>
    id === "figcraft"
      ? {
          kind: "rust-trunk",
          id: "figcraft",
          name: "FigCraft",
          source: upstreamDir,
          version: "0.20.0",
          revision,
          webDir: "apps/figcraft-web",
          cargoBin: "figcraft-web",
          cargoProfile: "web-release",
          wasmBindgen: "0.2.129" as const,
          minRustMinor: 95,
          fontsSource: fontsDir,
          fontsRevision,
          canvasId: "figcraft_canvas",
          editableRoots: ["apps/figcraft-web/", "crates/"],
          reviewedPatchSha256: NodeCrypto.hash("sha256", theirTitle),
        }
      : undefined;
  const buildCommand = async ({ workspace, distDir }: { workspace: string; distDir: string }) => {
    await NodeFSP.mkdir(distDir, { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(distDir, "index.html"),
      await NodeFSP.readFile(NodePath.join(workspace, "apps/figcraft-web/index.html"), "utf8"),
    );
    await NodeFSP.writeFile(NodePath.join(distDir, "figcraft-web.js"), "js");
    await NodeFSP.writeFile(NodePath.join(distDir, "figcraft-web_bg.wasm"), "wasm");
  };
  await NodeFSP.mkdir(NodePath.join(patchesDir, "reviewed"));
  await NodeFSP.writeFile(NodePath.join(patchesDir, "reviewed", `${revision}.patch`), theirTitle);
  const storeRoot = NodePath.join(basePath, "store");
  return {
    revision,
    makeManager(profile = storeRoot) {
      return createEditorSourceEditions(profile, {
        resolveSpec,
        basePatchesDir: (id) => (id === "figcraft" ? patchesDir : undefined),
        env: { PATH: binDir },
        buildCommand,
        freeBytes: async () => 64 * 1024 ** 3,
      });
    },
    profileRoot: (profile = storeRoot) => NodePath.join(profile, "figcraft"),
  };
}

type Manager = ReturnType<Awaited<ReturnType<typeof editorHarness>>["makeManager"]>;

const web = (workspace: string) => NodePath.join(workspace, "apps/figcraft-web/src/web.rs");
const menus = (workspace: string) => NodePath.join(workspace, "crates/ui-egui/src/menus.rs");
const footer = (label: string) =>
  `pub const MENU: &str = "Edit copy in PhotoCraft";\npub const FOOTER: &str = "${label}";\n`;

async function keep(manager: Manager, file: string, text: string) {
  await NodeFSP.writeFile(file, text);
  await manager.preview("figcraft", await manager.diff("figcraft"));
  await manager.save("figcraft");
}

// The state an older build left when it quit just after saving an added mod: nothing recorded yet,
// and the marker exactly as it was when the mod was added.
async function asCutOffByOlderBuild(folder: string) {
  for (const name of await NodeFSP.readdir(folder)) await NodeFSP.rm(NodePath.join(folder, name));
  await NodeFSP.writeFile(NodePath.join(folder, "staged"), "reviewed");
}

interface Entry {
  id: string;
  sha256: string;
  kind: string;
  patch: string;
}
async function history(workspace: string): Promise<Entry[]> {
  const folder = NodePath.join(workspace, ".git/agent-native/history");
  const index = JSON.parse(await NodeFSP.readFile(NodePath.join(folder, "INDEX.json"), "utf8"));
  return Promise.all(
    index.entries.map(async (entry: Entry & { patchFile: string }) => ({
      ...entry,
      patch: await NodeFSP.readFile(NodePath.join(folder, entry.patchFile), "utf8"),
    })),
  );
}

async function propose(
  workspace: string,
  base: string,
  version: string,
  app: string,
  patch: string,
  entries: Entry[],
  tweak: {
    mod?: Record<string, unknown>;
    listing?: Record<string, unknown>;
    tiles?: [Buffer, Buffer];
  } = {},
) {
  const folder = NodePath.join(workspace, ".agent-native-proposal");
  await NodeFSP.rm(folder, { recursive: true, force: true });
  await NodeFSP.mkdir(folder, { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(folder, "mod.json"),
    JSON.stringify({
      version: 1,
      app,
      base,
      appVersion: version,
      name: "Dark footer",
      instructions: "Changes the footer label. Review the single edited line.",
      patch,
      ...tweak.mod,
    }),
  );
  await NodeFSP.writeFile(
    NodePath.join(folder, "listing.json"),
    JSON.stringify({
      title: "Dark footer",
      summary: "A footer label tuned for dark themes.",
      tags: ["footer"],
      icon: "🌙",
      entries: entries.map(({ id, sha256 }) => ({ id, sha256 })),
      ...tweak.listing,
    }),
  );
  const [one, two] = tweak.tiles ?? [png(1), png(2)];
  await NodeFSP.writeFile(NodePath.join(folder, "tile-1.png"), one);
  await NodeFSP.writeFile(NodePath.join(folder, "tile-2.png"), two);
}

async function session(tmp: string) {
  const harness = await editorHarness(tmp);
  const first = harness.makeManager();
  await first.ensureTools("figcraft", async () => true);
  const workspace = await first.prepare("figcraft");
  const propose$ = (
    patch: string,
    entries: Entry[],
    tweak?: Parameters<typeof propose>[6],
    version = "0.20.0",
  ) => propose(workspace, harness.revision, version, "figcraft", patch, entries, tweak);
  const read = (revision = harness.revision, app = "figcraft") =>
    readModProposal(workspace, app, revision);
  return { harness, first, workspace, propose: propose$, read };
}

it("isolates a requested change from an earlier session's unrelated change", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-prop-"));
  const { harness, first, workspace, propose: write, read } = await session(tmp.path);

  expect(await read()).toBeUndefined();
  await keep(first, web(workspace), webText("Session A change"));

  // A week later, a new app run and a new chat: only the saved history remains.
  const later = harness.makeManager();
  expect(await later.prepare("figcraft")).toBe(workspace);
  await keep(later, menus(workspace), footer("Dark footer"));

  const [a, b] = await history(workspace);
  expect(a?.patch).toContain("Session A change");
  expect(b?.patch).toContain("Dark footer");
  expect(b?.patch).not.toContain("Session A change");
  expect([a?.kind, b?.kind]).toEqual(["edit", "edit"]);
  const guide = await NodeFSP.readFile(
    NodePath.join(workspace, ".agent-native-mod-guide.md"),
    "utf8",
  );
  expect(guide).toContain("Ask the user");
  const skill = await NodeFSP.readFile(
    new URL("../../../../skills/create-mod/SKILL.md", import.meta.url),
    "utf8",
  );
  expect(guide.split(skill.trim())).toHaveLength(2);
  expect(guide).toContain("Never publish");
  expect(guide).toContain("alert(), confirm() and prompt()");
  expect(guide).toContain("in-app");
  expect(guide).toContain("visible result");
  expect(guide).toContain("representative screenshots using a synthetic example");

  await write(b!.patch, [b!]);
  expect((await later.checkpoints("figcraft")).savedDigest).toBe(b!.sha256);
  await expect(
    readModProposal(workspace, "figcraft", harness.revision, undefined, a!.sha256),
  ).rejects.toThrow("different saved change");
  const proposal = await readModProposal(
    workspace,
    "figcraft",
    harness.revision,
    undefined,
    b!.sha256,
  );
  expect(proposal?.mod).toMatchObject({
    version: 1,
    app: "figcraft",
    base: harness.revision,
    appVersion: "0.20.0",
  });
  expect(proposal?.mod.patch).toContain("Dark footer");
  expect(proposal?.mod.patch).not.toContain("Session A change");
  expect(proposal?.listing).toMatchObject({
    title: "Dark footer",
    summary: "A footer label tuned for dark themes.",
    tags: ["footer"],
    extras: { icon: "🌙" },
  });
  expect(proposal?.listing.screenshots).toHaveLength(2);
  for (const shot of proposal!.listing.screenshots) {
    expect(shot.startsWith("data:image/png;base64,")).toBe(true);
    expect(Buffer.from(shot.split(",")[1]!, "base64").byteLength).toBeLessThanOrEqual(200 * 1024);
  }

  const folder = NodePath.join(workspace, ".agent-native-proposal");
  const preview = () =>
    readModProposal(workspace, "figcraft", harness.revision, undefined, b!.sha256, "preview");
  await NodeFSP.rm(NodePath.join(folder, "tile-2.png"));
  await expect(read()).rejects.toThrow("two screenshots");
  await expect(preview()).resolves.toMatchObject({
    missingScreenshots: [2],
    listing: { ...proposal!.listing, screenshots: proposal!.listing.screenshots.slice(0, 1) },
  });
  await NodeFSP.rm(NodePath.join(folder, "tile-1.png"));
  await expect(preview()).resolves.toMatchObject({
    missingScreenshots: [1, 2],
    listing: { screenshots: [] },
  });
  await NodeFSP.writeFile(NodePath.join(folder, "tile-1.png"), "invalid");
  await expect(preview()).rejects.toThrow("tile-1.png");

  // The cumulative edition carries session A too. Declaring only B makes it mixed.
  await write(a!.patch + b!.patch, [b!]);
  await expect(read()).rejects.toThrow("Mixed proposal");
  await write(b!.patch, [a!, b!]);
  await expect(read()).rejects.toThrow("contributes nothing");
  await write(a!.patch + b!.patch, [a!, b!]);
  expect((await read())?.mod.patch).toContain("Session A change");

  // Publishing from a workspace that did not write anything yields no proposal.
  await NodeFSP.rm(NodePath.join(workspace, ".agent-native-proposal"), { recursive: true });
  expect(await read()).toBeUndefined();
});

it("edits a private listing without changing the selected patch or submitting an older version", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-edit-"));
  const { harness, first, workspace, propose, read } = await session(tmp.path);
  await keep(first, web(workspace), webText("Unrelated change"));
  await keep(first, menus(workspace), footer("Dark footer"));
  const [, selected] = await history(workspace);
  await propose(selected!.patch, [selected!]);
  const original = (await read())!;
  const reviewedDigest = proposalHash(original);
  const fields = { title: "Night footer", summary: "Make the footer easier to read.", icon: "✨" };
  const edit = (patch = fields) =>
    readModProposal(workspace, "figcraft", harness.revision, { ...patch, reviewedDigest });
  await expect(edit({ ...fields, icon: "text" })).rejects.toThrow(/single emoji/);
  await expect(edit({ ...fields, summary: "user@example.net" })).rejects.toThrow(/email/);
  expect(await read()).toEqual(original);
  const revised = (await edit())!;
  expect(revised).toEqual({
    ...original,
    listing: {
      ...original.listing,
      title: fields.title,
      summary: fields.summary,
      extras: { icon: fields.icon },
    },
  });
  expect(revised.mod.patch).not.toContain("Unrelated change");
  await expect(edit()).rejects.toThrow(/changed/);
  expect(await read()).toEqual(revised);

  const transport = vi
    .fn()
    .mockResolvedValue({ status: 200, json: { id: "private", status: "pending" } });
  const review = createModReview(NodePath.join(tmp.path, "receipts"), transport);
  await expect(review.submit(revised, reviewedDigest)).rejects.toThrow(/changed/);
  expect(transport).not.toHaveBeenCalled();
  await review.submit(revised, proposalHash(revised));
  expect(transport).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ method: "POST", body: revised }),
  );
  await expect(review.status((await read())!)).resolves.toMatchObject({
    id: "private",
    status: "pending",
  });
});

it("can still share a change when the app quits while keeping it", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-prop-"));
  const { harness, first, workspace, propose: write, read } = await session(tmp.path);
  await NodeFSP.writeFile(web(workspace), webText("Session A change"));
  await first.preview("figcraft", await first.diff("figcraft"));
  quit.at = "after";
  await expect(first.save("figcraft")).rejects.toThrow("quit");

  const later = harness.makeManager();
  await later.prepare("figcraft");
  // The change is saved, so there is nothing left to preview and keep a second time.
  await expect(later.preview("figcraft", await later.diff("figcraft"))).rejects.toThrow(
    "No source changes found",
  );
  const [entry] = await history(workspace);
  expect(entry?.kind).toBe("edit");
  expect(entry?.patch).toContain("Session A change");
  await write(entry!.patch, [entry!]);
  await expect(read()).resolves.toMatchObject({ listing: { title: "Dark footer" } });
});

it.each(["before", "after"] as const)(
  "keeps authorship when keeping an installed mod is cut off %s the save",
  async (at) => {
    await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-prop-"));
    const { harness, first, workspace } = await session(tmp.path);
    await keep(first, web(workspace), webText("Their change"));
    const [theirs] = await history(workspace);

    const profile = NodePath.join(tmp.path, "profile-b");
    const recipient = harness.makeManager(profile);
    await recipient.ensureTools("figcraft", async () => true);
    const clean = await recipient.prepare("figcraft");
    const staged = await recipient.stageImported("figcraft", theirs!.patch, harness.revision);
    await recipient.preview("figcraft", staged);
    quit.at = at;
    await expect(recipient.save("figcraft")).rejects.toThrow("quit");

    const later = harness.makeManager(profile);
    await later.prepare("figcraft");
    if (at === "before") {
      await later.preview("figcraft", await later.diff("figcraft"));
      await later.save("figcraft");
    }
    await keep(later, menus(clean), footer("My own footer"));

    const entries = await history(clean);
    expect(entries.find((entry) => entry.patch.includes("My own footer"))?.kind).toBe("edit");
    const installed = entries.filter((entry) => entry.patch.includes("Their change"));
    expect(installed.length).toBeGreaterThan(0);
    expect(installed.every((entry) => entry.kind === "reviewed")).toBe(true);
  },
);

it("marks a mod that is kept after a restart as installed", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-prop-"));
  const { harness, first, workspace } = await session(tmp.path);
  await keep(first, web(workspace), webText("Their change"));
  const [theirs] = await history(workspace);

  const profile = NodePath.join(tmp.path, "profile-b");
  const recipient = harness.makeManager(profile);
  await recipient.ensureTools("figcraft", async () => true);
  const clean = await recipient.prepare("figcraft");
  await recipient.stageImported("figcraft", theirs!.patch, harness.revision);

  const later = harness.makeManager(profile);
  await later.prepare("figcraft");
  await later.preview("figcraft", await later.diff("figcraft"));
  await later.save("figcraft");

  expect((await history(clean)).map((entry) => entry.kind)).toEqual(["reviewed"]);
});

it("keeps the next change the user's own after an older build's Keep was cut off", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-prop-"));
  const { harness, first, workspace } = await session(tmp.path);
  await keep(first, web(workspace), webText("Their change"));
  const [theirs] = await history(workspace);

  const profile = NodePath.join(tmp.path, "profile-b");
  const recipient = harness.makeManager(profile);
  await recipient.ensureTools("figcraft", async () => true);
  const clean = await recipient.prepare("figcraft");
  await recipient.preview(
    "figcraft",
    await recipient.stageImported("figcraft", theirs!.patch, harness.revision),
  );
  quit.at = "after";
  await expect(recipient.save("figcraft")).rejects.toThrow("quit");
  await asCutOffByOlderBuild(NodePath.join(harness.profileRoot(profile), "history"));

  const later = harness.makeManager(profile);
  await later.prepare("figcraft");
  await keep(later, menus(clean), footer("My own footer"));

  expect((await history(clean)).map((entry) => entry.kind)).toEqual(["edit"]);
});

it.each(["imported", "adapted"] as const)(
  "keeps an %s mod marked installed when the app quits as its files land",
  async (how) => {
    await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-prop-"));
    const { harness, first, workspace } = await session(tmp.path);
    let add = () =>
      first.stageImported("figcraft", theirTitle, harness.revision) as Promise<unknown>;
    if (how === "adapted") {
      const mods = [theirMod("figcraft", harness.revision, theirTitle)];
      const { candidate } = await first.adapt("figcraft", { action: "reviewedAdapt", mods });
      await NodeFSP.writeFile(web(candidate!.workspace), webText("Their change"));
      const request = { mods, candidate };
      const { patch } = await first.adapt("figcraft", { action: "reviewedInspect", ...request });
      add = () => first.adapt("figcraft", { action: "reviewedStage", ...request, expected: patch });
    }
    await quitAt("files", add);

    const later = harness.makeManager();
    await later.prepare("figcraft");
    await later.preview("figcraft", await later.diff("figcraft"));
    await later.save("figcraft");

    expect((await history(workspace)).map((entry) => entry.kind)).toEqual(["reviewed"]);
  },
);

it("keeps the next change the user's own when the app quits before a mod's files land", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-prop-"));
  const { harness, first, workspace } = await session(tmp.path);
  await quitAt("mark", () => first.stageImported("figcraft", theirTitle, harness.revision));

  const later = harness.makeManager();
  await later.prepare("figcraft");
  expect(await later.diff("figcraft")).toBe("");
  await keep(later, menus(workspace), footer("My own footer"));

  expect((await history(workspace)).map((entry) => entry.kind)).toEqual(["edit"]);
});

it("takes a half-installed mod back out before the workspace is edited again", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-prop-"));
  const { harness, first, workspace } = await session(tmp.path);
  await quitAt("files", () => first.applyReviewed("figcraft", install(theirTitle)));

  const later = harness.makeManager();
  await later.prepare("figcraft");
  await keep(later, menus(workspace), footer("My own footer"));

  const [entry, ...rest] = await history(workspace);
  expect(rest).toEqual([]);
  expect(entry?.patch).toContain("My own footer");
  expect(entry?.patch).not.toContain("Their change");
});

it("reviews the same draft again after a check is killed while git holds its lock", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-prop-"));
  const { harness, first, workspace, propose: write, read } = await session(tmp.path);
  await keep(first, web(workspace), webText("Session A change"));
  const [a] = await history(workspace);
  await write(a!.patch, [a!]);
  const draft = () =>
    Promise.all(
      ["mod.json", "listing.json", "tile-1.png", "tile-2.png"].map((name) =>
        NodeFSP.readFile(NodePath.join(workspace, ".agent-native-proposal", name)),
      ),
    );
  const reviewed = await read();
  const written = await draft();

  const shim = NodePath.join(tmp.path, "bin", "git");
  const passthrough = await NodeFSP.readFile(shim, "utf8");
  await NodeFSP.writeFile(
    shim,
    passthrough.replace(
      "\n",
      '\nif [ -n "$GIT_INDEX_FILE" ]; then : > "$GIT_INDEX_FILE.lock"; kill -KILL $$; fi\n',
    ),
  );
  await expect(read()).rejects.toThrow();
  await NodeFSP.writeFile(shim, passthrough);
  expect(await NodeFSP.readdir(NodePath.join(workspace, ".git"))).toEqual(
    expect.arrayContaining([expect.stringMatching(/\.index\.lock$/)]),
  );

  // A restarted app reviews on its own, even while a second review is open.
  await harness.makeManager().prepare("figcraft");
  expect(await Promise.all([read(), read()])).toEqual([reviewed, reviewed]);
  expect(await draft()).toEqual(written);
});

it("applies the accepted proposal to a clean install without the other change", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-prop-"));
  const { harness, first, workspace, propose: write, read } = await session(tmp.path);
  await keep(first, web(workspace), webText("Session A change"));
  await keep(first, menus(workspace), footer("Dark footer"));
  const entries = await history(workspace);
  const b = entries.at(-1)!;
  await write(b.patch, [b]);
  const { mod } = (await read())!;

  const profile = NodePath.join(tmp.path, "profile-b");
  const recipient = harness.makeManager(profile);
  await recipient.ensureTools("figcraft", async () => true);
  const clean = await recipient.prepare("figcraft");
  const staged = await recipient.stageImported("figcraft", mod.patch, mod.base);
  expect(staged).toContain("Dark footer");
  expect(staged).not.toContain("Session A change");
  expect(await NodeFSP.readFile(web(clean), "utf8")).toContain("Stock");

  // What the recipient keeps came from a mod. It is never offered as their own change.
  await recipient.preview("figcraft", staged);
  await recipient.save("figcraft");
  const received = await history(clean);
  expect(received.map((entry) => entry.kind)).toEqual(["reviewed"]);
  await propose(clean, harness.revision, "0.20.0", "figcraft", received[0]!.patch, received);
  await expect(readModProposal(clean, "figcraft", harness.revision)).rejects.toThrow(
    "not the user's own change",
  );
});

function labels(extra: Record<string, unknown> = {}) {
  return (
    JSON.stringify(
      { labels: { paste: "Paste", copy: "Copy", ...extra, cut: "Cut", undo: "Undo" } },
      null,
      2,
    ) + "\n"
  );
}

it.each([true, false])(
  "isolates adjacent locale insertions with the later mod first: %s",
  async (laterFirst) => {
    await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-prop-"));
    const { harness, first, workspace, propose: write, read } = await session(tmp.path);
    const file = "apps/figcraft-web/src/locales/en.json";
    const local = NodePath.join(workspace, file);
    const badge = { selectionSize: "Selection size", selected: "Selected" };
    const palette = { brandPalette: "Brand palette", color: "Brand color" };
    await NodeFSP.writeFile(web(workspace), webText("Badge"));
    await keep(first, local, labels(badge));
    await NodeFSP.writeFile(menus(workspace), footer("Palette"));
    const both = labels({ ...palette, ...badge });
    await keep(first, local, both);
    const entries = await history(workspace);
    expect(entries).toHaveLength(2);
    const unsaved = webText("Working on another change");
    await NodeFSP.writeFile(web(workspace), unsaved);
    for (const i of laterFirst ? [1, 0] : [0, 1]) {
      const entry = entries[i]!;
      await write(entry.patch, [entry]);
      await NodeFSP.unlink(NodePath.join(workspace, ".agent-native-proposal/mod.json"));
      const proposal = (await read())!;
      const bundle = canonicalModBundle(proposal, proposalHash(proposal));
      const { mod } = previewModZip(buildModZip(bundle.files));
      expect(mod.patch).toBe(proposal.mod.patch);
      expect(mod.patch).not.toMatch(i ? /selectionSize|Badge|Selected/ : /[Pp]alette|Brand color/);
      const recipient = harness.makeManager(NodePath.join(tmp.path, "clean-" + i));
      await recipient.ensureTools("figcraft", async () => true);
      const clean = await recipient.prepare("figcraft");
      await recipient.stageImported("figcraft", mod.patch, mod.base);
      expect(await NodeFSP.readFile(NodePath.join(clean, file), "utf8")).toBe(
        labels(i ? palette : badge),
      );
      expect(await NodeFSP.readFile(web(clean), "utf8")).toBe(i ? webText() : webText("Badge"));
      expect(await NodeFSP.readFile(menus(clean), "utf8")).toBe(footer(i ? "Palette" : "Default"));
      expect(await NodeFSP.readFile(local, "utf8")).toBe(both);
      expect(await NodeFSP.readFile(web(workspace), "utf8")).toBe(unsaved);
      expect(await history(workspace)).toEqual(entries);
    }
  },
);

it("reviews a real dependency together only with the selected change and the exact reviewed patch", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-prop-"));
  const { harness, first, workspace, propose: write, read } = await session(tmp.path);
  const file = NodePath.join(workspace, "apps/figcraft-web/src/locales/en.json");
  await keep(first, web(workspace), webText("Unrelated edit"));
  await keep(first, file, labels({ badge: { title: "Selection size" } }));
  await keep(first, file, labels({ badge: { color: "Brand color", title: "Selection size" } }));
  const entries = await history(workspace);
  const latest = entries.at(-1)!;
  await write(latest.patch, [latest]);
  await NodeFSP.unlink(NodePath.join(workspace, ".agent-native-proposal/mod.json"));
  await expect(read()).rejects.toThrow(/depends on another change|rolled back or replaced/);

  const pinned = (sha: string, mode: "preview" | "complete", digest?: string) =>
    readModProposal(workspace, "figcraft", harness.revision, undefined, sha, mode, digest);
  await write(latest.patch, entries.slice(1));
  await NodeFSP.unlink(NodePath.join(workspace, ".agent-native-proposal/mod.json"));
  await expect(pinned(entries[0]!.sha256, "preview")).rejects.toThrow("different saved change");
  const { includedChanges, ...proposal } = (await pinned(latest.sha256, "preview"))!;
  expect(includedChanges).toHaveLength(2);
  await expect(pinned(latest.sha256, "complete")).rejects.toThrow(/review/i);
  await expect(pinned(latest.sha256, "complete", "a".repeat(64))).rejects.toThrow(/review/i);
  const digest = proposalHash(proposal);
  const verified = (await pinned(latest.sha256, "complete", digest))!;
  expect(verified).toEqual(proposal);
  const { mod } = previewModZip(buildModZip(canonicalModBundle(verified, digest).files));
  expect(mod.patch).not.toContain("Unrelated edit");
  const recipient = harness.makeManager(NodePath.join(tmp.path, "clean"));
  await recipient.ensureTools("figcraft", async () => true);
  const clean = await recipient.prepare("figcraft");
  await recipient.stageImported("figcraft", mod.patch, mod.base);
  expect(
    await NodeFSP.readFile(NodePath.join(clean, NodePath.relative(workspace, file)), "utf8"),
  ).toBe(await NodeFSP.readFile(file, "utf8"));
  expect(await NodeFSP.readFile(web(clean), "utf8")).toBe(webText());
  expect(await NodeFSP.readFile(web(workspace), "utf8")).toBe(webText("Unrelated edit"));
  expect(await history(workspace)).toEqual(entries);
});

it("cuts a neighbouring change in the same file against stock source", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-prop-"));
  const { harness, first, workspace, propose: write, read } = await session(tmp.path);
  await keep(first, web(workspace), webText("Title A"));
  const later = harness.makeManager();
  await later.prepare("figcraft");
  await keep(later, web(workspace), webText("Title A", "Sub B"));
  const [a, b] = await history(workspace);
  expect(b?.patch).toContain("Title A");

  // The saved delta carries the neighbour's line as context, so it alone is not a stock patch.
  await write(b!.patch, [b!]);
  await expect(read()).rejects.toThrow("depends on another change");

  // The guide's recipe turns it into a stock-context patch without the neighbour.
  const run = (args: string[], index: string, input?: string) =>
    NodeChildProcess.execFileSync("git", args, {
      cwd: workspace,
      encoding: "utf8",
      input,
      env: { PATH: process.env.PATH, GIT_INDEX_FILE: index, GIT_CONFIG_GLOBAL: "/dev/null" },
    });
  const index = NodePath.join(tmp.path, "recipe.index");
  run(["read-tree", harness.revision], index);
  for (const name of await NodeFSP.readdir(NodePath.join(workspace, ".agent-native-base-patches")))
    run(["apply", "--cached", NodePath.join(workspace, ".agent-native-base-patches", name)], index);
  const stock = run(["write-tree"], index).trim();
  run(["apply", "--cached", "-C0", "-"], index, b!.patch);
  const next = run(["write-tree"], index).trim();
  const cut = run(["diff", "--no-renames", "--no-ext-diff", "--full-index", stock, next], index);
  expect(cut).toContain("Sub B");
  expect(cut).not.toContain("Title A");

  await write(cut, [b!]);
  const proposal = await read();
  expect(proposal?.mod.patch).toBe(cut);

  const recipient = harness.makeManager(NodePath.join(tmp.path, "profile-b"));
  await recipient.ensureTools("figcraft", async () => true);
  const clean = await recipient.prepare("figcraft");
  const staged = await recipient.stageImported("figcraft", cut, harness.revision);
  expect(staged).toContain("Sub B");
  expect(await NodeFSP.readFile(web(clean), "utf8")).toBe(webText("Stock", "Sub B"));

  // Taking A's change together with B's needs both declared.
  await write(cut, [a!, b!]);
  await expect(read()).rejects.toThrow("contributes nothing");
  const guide = await NodeFSP.readFile(
    NodePath.join(workspace, ".agent-native-mod-guide.md"),
    "utf8",
  );
  expect(guide).toContain("The app replays selected edits in save order");
  expect(guide).toContain("Icon format:");
  expect(guide).toContain("never use `🖌️`");
  expect(guide).toContain("Never draw fake UI mockups");
  expect(guide).toContain("before/result");
  expect(guide).toContain("agent_native_screenshot");
  expect(guide).toContain("app_open_publish_mod");
  expect(guide).toContain("Export ZIP or Publish on GitHub");
  const exclude = await NodeFSP.readFile(NodePath.join(workspace, ".git/info/exclude"), "utf8");
  expect(exclude).toContain(".agent-native-proposal/");
});

it("rejects a change that depends on another saved change instead of guessing", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-prop-"));
  const { first, workspace, propose: write, read } = await session(tmp.path);
  await keep(first, menus(workspace), footer("Footer one"));
  await keep(first, menus(workspace), footer("Footer two"));
  const [one, two] = await history(workspace);
  expect(two?.patch).toContain("Footer one");

  await write(two!.patch, [two!]);
  await expect(read()).rejects.toThrow("depends on another change");
  // The earlier change was replaced by the later one, so it is no longer what is installed.
  await write(one!.patch, [one!]);
  await expect(read()).rejects.toThrow("rolled back or replaced");
});

it("rejects stale proposals", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-prop-"));
  const { harness, first, workspace, propose: write, read } = await session(tmp.path);
  await keep(first, web(workspace), webText("Session A change"));
  await keep(first, menus(workspace), footer("Dark footer"));
  const [a, b] = await history(workspace);
  await write(b!.patch, [b!]);
  expect(await read()).toBeDefined();

  await expect(read("1".repeat(40))).rejects.toThrow("another version");
  await expect(read(harness.revision, "photocraft")).rejects.toThrow("Expected a figcraft");
  await write(b!.patch, [b!], { mod: { appVersion: "0.19.0" } });
  await expect(read()).rejects.toThrow("version 0.19.0");
  await write(b!.patch, [b!], { mod: { base: "2".repeat(40) } });
  await expect(read()).rejects.toThrow("Stale proposal");
  await write(b!.patch, [{ ...b!, sha256: "0".repeat(64) }]);
  await expect(read()).rejects.toThrow("gone or changed");
  await write(b!.patch, [{ ...b!, id: "h-20200101000000000-aaaaaaaaaaaa" }]);
  await expect(read()).rejects.toThrow("gone or changed");

  // Rolling the change back means the proposal no longer describes the installed edition.
  await write(b!.patch, [b!]);
  await first.rollback("figcraft");
  await expect(read()).rejects.toThrow("rolled back or replaced");
  await write(a!.patch, [a!]);
  expect((await read())?.mod.patch).toContain("Session A change");
  await first.rollback("figcraft");
  await expect(read()).rejects.toThrow("nothing to share");
});

it("rejects private details, bad tiles and bad listings", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-prop-"));
  const { first, workspace, propose: write, read } = await session(tmp.path);
  await keep(first, menus(workspace), footer("Dark footer"));
  const [b] = await history(workspace);
  const ok = async () => {
    await write(b!.patch, [b!]);
    expect(await read()).toBeDefined();
  };
  await ok();

  await write(b!.patch, [b!], { mod: { instructions: "Edited in /Users/someone/secret/app" } });
  await expect(read()).rejects.toThrow("local folder path");
  await write(b!.patch, [b!], { listing: { summary: "Mail me at person@example.com" } });
  await expect(read()).rejects.toThrow("email address");
  await write(b!.patch, [b!], { mod: { instructions: `token = "ghp_${"a".repeat(30)}"` } });
  await expect(read()).rejects.toThrow("GitHub token");
  await write(b!.patch, [b!], { mod: { screenshots: [] } });
  await expect(read()).rejects.toThrow("tile-1.png");
  await write(b!.patch, [b!], { mod: { surprise: true } });
  await expect(read()).rejects.toThrow("Invalid source mod field");

  const text = chunk("tEXt", Buffer.from("Comment\0from /private/home"));
  await write(b!.patch, [b!], { tiles: [png(1, [text]), png(2)] });
  await expect(read()).rejects.toThrow("tile-1.png carries a tEXt section");
  await write(b!.patch, [b!], { tiles: [png(3), png(3)] });
  await expect(read()).rejects.toThrow("two different screenshots");
  await write(b!.patch, [b!], { tiles: [Buffer.from("not a png"), png(2)] });
  await expect(read()).rejects.toThrow("tile-1.png is not a PNG");
  await write(b!.patch, [b!], {
    tiles: [png(1), Buffer.concat([png(2), Buffer.alloc(201 * 1024)])],
  });
  await expect(read()).rejects.toThrow("tile-2.png");
  for (const icon of ["moon", "🌙🌙", ""]) {
    await write(b!.patch, [b!], { listing: { icon } });
    await expect(read()).rejects.toThrow("single emoji");
  }
  await write(b!.patch, [b!], { listing: { entries: [] } });
  await expect(read()).rejects.toThrow("saved changes");
  await write(b!.patch, [b!], {
    mod: { patch: b!.patch.replace("crates/ui-egui/src/menus.rs", "Cargo.toml") },
  });
  await expect(read()).rejects.toThrow();

  const outside = NodePath.join(tmp.path, "elsewhere");
  await NodeFSP.mkdir(outside);
  await expect(readModProposal(outside, "figcraft", b!.sha256.slice(0, 40))).rejects.toThrow(
    "not a managed",
  );
  await ok();
  const folder = NodePath.join(workspace, ".agent-native-proposal");
  await NodeFSP.rm(NodePath.join(folder, "tile-1.png"));
  await NodeFSP.symlink(NodePath.join(folder, "tile-2.png"), NodePath.join(folder, "tile-1.png"));
  await expect(read()).rejects.toThrow();
});

it("keeps bounded private history", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-hist-"));
  const store = createModHistory(NodePath.join(tmp.path, "history"), { app: "t3", version: "1" });
  const patch = (n: number) =>
    [
      "diff --git a/apps/web/src/a.ts b/apps/web/src/a.ts",
      "--- a/apps/web/src/a.ts",
      "+++ b/apps/web/src/a.ts",
      "@@ -1 +1 @@",
      "-old",
      `+new ${n}`,
      "",
    ].join("\n");
  for (let n = 0; n < 45; n++)
    await store.record({
      kind: "edit",
      base: "a".repeat(40),
      patch: patch(n),
      at: new Date(Date.UTC(2026, 0, 1, 0, 0, n)),
    });
  const kept = await store.list();
  expect(kept).toHaveLength(40);
  expect(kept[0]?.patch).toContain("new 5");
  expect(
    await store.record({ kind: "edit", base: "a".repeat(40), patch: "not a patch\n" }),
  ).toBeUndefined();
  const info = await NodeFSP.stat(NodePath.join(tmp.path, "history", `${kept[0]!.id}.json`));
  expect(info.mode & 0o077).toBe(0);
});

const builder = '#!/bin/sh\nset -eu\nmkdir "$3"\ncat src/index.css > "$3/index.html"\n';

async function t3Fixture(root: string, css = "body {}\n") {
  const origin = NodePath.join(root, "upstream");
  fixture.origin = origin;
  const run = (cwd: string, ...args: string[]) =>
    NodeChildProcess.execFileSync(
      "git",
      [
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=f@localhost",
        ...args,
      ],
      { cwd, encoding: "utf8" },
    ).trim();
  const web$ = NodePath.join(origin, "apps/web");
  const bin = NodePath.join(web$, "node_modules/.bin");
  await NodeFSP.mkdir(NodePath.join(web$, "src"), { recursive: true });
  await NodeFSP.mkdir(bin, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(origin, "git-upload-pack"), "#!/bin/sh\nexit 1\n", {
    mode: 0o755,
  });
  await NodeFSP.writeFile(NodePath.join(web$, "vite.config.ts"), "// pinned\n");
  await NodeFSP.writeFile(NodePath.join(web$, "src/index.css"), css);
  await NodeFSP.writeFile(NodePath.join(web$, "src/theme.css"), ".card {}\n");
  await NodeFSP.writeFile(NodePath.join(bin, "vp"), builder, { mode: 0o755 });
  const target = NodePath.join(web$, "node_modules/vite-plus/bin");
  await NodeFSP.mkdir(target, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(target, "../package.json"), '{"bin":{"vp":"./bin/vp"}}');
  await NodeFSP.writeFile(NodePath.join(target, "vp"), builder);
  run(origin, "init", "--quiet");
  run(origin, "add", "--force", "apps");
  run(origin, "commit", "--quiet", "--no-gpg-sign", "-m", "fixture");
  return run(origin, "rev-parse", "HEAD");
}

it("can still share a T3 change when the app quits while keeping it", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-t3 "));
  const pin = await t3Fixture(root.path);
  const first = createSourceEditions(root.path, pin);
  await first.ensureTools(async () => true);
  const workspace = await first.prepare();
  await NodeFSP.writeFile(NodePath.join(workspace, "apps/web/src/theme.css"), ".card { top: 0 }\n");
  await first.preview(await first.diff());
  quit.at = "after";
  await expect(first.save()).rejects.toThrow("quit");

  await createSourceEditions(root.path, pin).prepare();
  const [entry] = await history(workspace);
  expect(entry?.kind).toBe("edit");
  await propose(workspace, pin, guestVersion, "t3", entry!.patch, [entry!]);
  await expect(readModProposal(workspace, "t3", pin)).resolves.toBeDefined();
});

it("keeps the next T3 change the user's own after an older build's Keep was cut off", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-t3 "));
  const pin = await t3Fixture(root.path);
  const first = createSourceEditions(root.path, pin);
  await first.ensureTools(async () => true);
  const workspace = await first.prepare();
  await first.apply(
    [
      "diff --git a/apps/web/src/theme.css b/apps/web/src/theme.css",
      "--- a/apps/web/src/theme.css",
      "+++ b/apps/web/src/theme.css",
      "@@ -1 +1 @@",
      "-.card {}",
      "+.card { top: 0 }",
      "",
    ].join("\n"),
  );
  await first.preview(await first.diff());
  quit.at = "after";
  await expect(first.save()).rejects.toThrow("quit");
  await asCutOffByOlderBuild(NodePath.join(root.path, "history"));

  const later = createSourceEditions(root.path, pin);
  await later.prepare();
  await NodeFSP.writeFile(NodePath.join(workspace, "apps/web/src/index.css"), "body { top: 0 }\n");
  await later.preview(await later.diff());
  await later.save();

  expect((await history(workspace)).map((entry) => entry.kind)).toEqual(["edit"]);
});

it.each(["installed", "adapted"] as const)(
  "keeps an %s T3 mod marked installed when the app quits as its files land",
  async (how) => {
    await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-t3 "));
    const pin = await t3Fixture(root.path);
    const first = createSourceEditions(root.path, pin);
    await first.ensureTools(async () => true);
    const workspace = await first.prepare();
    let add = () => first.apply(theirCard, true) as Promise<unknown>;
    if (how === "adapted") {
      const mods = [theirMod("t3", pin, theirCard)];
      const { candidate } = await first.adapt({ action: "reviewedAdapt", mods });
      await NodeFSP.writeFile(
        NodePath.join(candidate!.workspace, "apps/web/src/theme.css"),
        ".card { top: 0 }\n",
      );
      const request = { mods, candidate };
      const { patch } = await first.adapt({ action: "reviewedInspect", ...request });
      add = () => first.adapt({ action: "reviewedStage", ...request, expected: patch });
    }
    await quitAt("files", add);

    const later = createSourceEditions(root.path, pin);
    await later.prepare();
    await later.preview(await later.diff());
    await later.save();

    expect((await history(workspace)).map((entry) => entry.kind)).toEqual(["reviewed"]);
  },
);

it("takes a half-installed T3 mod back out before the workspace is edited again", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-t3 "));
  const pin = await t3Fixture(root.path);
  const first = createSourceEditions(root.path, pin);
  await first.ensureTools(async () => true);
  const workspace = await first.prepare();
  await quitAt("files", () => first.applyReviewed(install(theirCard)));

  const later = createSourceEditions(root.path, pin);
  await later.prepare();
  await NodeFSP.writeFile(NodePath.join(workspace, "apps/web/src/index.css"), "body { top: 0 }\n");
  await later.preview(await later.diff());
  await later.save();

  const [entry, ...rest] = await history(workspace);
  expect(rest).toEqual([]);
  expect(entry?.patch).toContain("index.css");
  expect(entry?.patch).not.toContain("theme.css");
});

it("selects whole hunks of a single saved edit and refuses missing or repeated sections", async () => {
  await using tmp = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-hunks-"));
  const { first, workspace, propose: write, read } = await session(tmp.path);
  await NodeFSP.writeFile(web(workspace), webText("Unrelated title"));
  await keep(first, menus(workspace), footer("Only the footer"));
  const [both] = await history(workspace);
  const folder = NodePath.join(workspace, ".agent-native-proposal");
  const select = async (hunks: number[]) => {
    await write(both!.patch, [both!], {
      listing: { entries: [{ id: both!.id, sha256: both!.sha256, hunks }] },
    });
    await NodeFSP.unlink(NodePath.join(folder, "mod.json"));
    return read();
  };
  const chosen = await select([2]);
  expect(chosen?.mod.patch).toContain("Only the footer");
  expect(chosen?.mod.patch).not.toContain("Unrelated title");
  await expect(select([2, 2])).rejects.toThrow(/numbered sections/);
  await expect(select([3])).rejects.toThrow(/numbered sections/);
});

it("replays selected refinements in history order at the original selector on clean stock", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-cut-"));
  const style = (button: number, other: number, tone = "black") =>
    [
      ".button {",
      `  padding: ${button}px;`,
      "}",
      ".other {",
      `  padding: ${other}px;`,
      "}",
      "body {",
      `  color: ${tone};`,
      "}",
      "",
    ].join("\n");
  const pin = await t3Fixture(root.path, style(12, 12));
  const app = createSourceEditions(root.path, pin);
  await app.ensureTools(async () => true);
  const workspace = await app.prepare();
  const file = "apps/web/src/index.css";
  for (const text of [style(8, 12), style(8, 12, "red"), style(6, 12, "red"), style(6, 6, "red")]) {
    await NodeFSP.writeFile(NodePath.join(workspace, file), text);
    await app.preview(await app.diff());
    await app.save();
  }
  const [first, , last, other] = await history(workspace);
  const read = () => readModProposal(workspace, "t3", pin);
  const final = first!.patch.replace("+  padding: 8px;", "+  padding: 6px;");
  await propose(workspace, pin, guestVersion, "t3", final, [last!, first!]);
  const selected = (await read())!;
  expect(selected.mod.patch).not.toContain("red");
  const clean = NodePath.join(root.path, "recipient");
  await NodeFSP.mkdir(clean);
  await git(clean, ["clone", "--quiet", "--local", fixture.origin, "."]);
  NodeChildProcess.execFileSync("git", ["apply", "-"], { cwd: clean, input: selected.mod.patch });
  expect(await NodeFSP.readFile(NodePath.join(clean, file), "utf8")).toBe(style(6, 12));

  // Identical changed lines in a different selector are not interchangeable.
  await propose(workspace, pin, guestVersion, "t3", final, [other!]);
  await expect(read()).rejects.toThrow(/Mixed proposal|depends on another change/);
  await propose(workspace, pin, guestVersion, "t3", final, [first!, last!]);
  const folder = NodePath.join(workspace, ".agent-native-proposal");
  await NodeFSP.unlink(NodePath.join(folder, "mod.json"));
  const generated = (await read())!;
  expect(generated.mod.patch).toContain("+  padding: 6px;");
  expect(generated.mod.patch).not.toContain("red");
  const edited = (await readModProposal(workspace, "t3", pin, {
    reviewedDigest: proposalHash(generated),
    title: "Flat buttons",
    summary: "Tighten button padding.",
    icon: "🪶",
  }))!;
  expect(edited).toEqual(await read());
  expect(edited.mod.patch).toBe(generated.mod.patch);
  await NodeFSP.writeFile(NodePath.join(folder, "tile-2.png"), png(99));
  const refreshed = (await read())!;
  expect(refreshed.mod).toEqual(edited.mod);
  expect(refreshed.listing.screenshots[1]).not.toEqual(edited.listing.screenshots[1]);
  const transport = vi.fn();
  const review = createModReview(NodePath.join(root.path, "review"), transport);
  await expect(review.submit(refreshed, proposalHash(edited))).rejects.toThrow(/changed/);
  expect(transport).not.toHaveBeenCalled();
  expect(await NodeFSP.readFile(NodePath.join(workspace, file), "utf8")).toBe(style(6, 6, "red"));
});

it("isolates a saved T3 change across sessions and rejects it once stale", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-t3 "));
  const pin = await t3Fixture(root.path);
  const first = createSourceEditions(root.path, pin);
  await first.ensureTools(async () => true);
  const workspace = await first.prepare();
  const css = NodePath.join(workspace, "apps/web/src/index.css");
  const theme = NodePath.join(workspace, "apps/web/src/theme.css");
  const keepT3 = async (engine: typeof first, file: string, text: string) => {
    await NodeFSP.writeFile(file, text);
    await engine.preview(await engine.diff());
    await engine.save();
  };
  const read = () => readModProposal(workspace, "t3", pin);

  await keepT3(first, theme, ".card { color: red; }\n");
  const later = createSourceEditions(root.path, pin);
  await later.prepare();
  await keepT3(later, css, "body { color: blue; }\n");

  const [a, b] = await history(workspace);
  expect(a?.patch).toContain("theme.css");
  expect(b?.patch).toContain("index.css");
  expect(
    await NodeFSP.readFile(NodePath.join(workspace, ".agent-native-mod-guide.md"), "utf8"),
  ).toContain("Ask the user");

  await propose(workspace, pin, guestVersion, "t3", b!.patch, [b!]);
  const proposal = await read();
  expect(proposal?.mod.patch).toContain("color: blue");
  expect(proposal?.mod.patch).not.toContain("color: red");
  expect(proposal?.listing.screenshots).toHaveLength(2);
  await propose(workspace, pin, guestVersion, "t3", a!.patch + b!.patch, [b!]);
  await expect(read()).rejects.toThrow("Mixed proposal");

  await propose(workspace, pin, guestVersion, "t3", b!.patch, [b!]);
  await later.rollback();
  await expect(read()).rejects.toThrow("rolled back or replaced");
  // The guide file never counts as an edit outside the web source.
  expect(await later.diff()).toBe("");
  await expect(readModProposal(workspace, "t3", "3".repeat(40))).rejects.toThrow("another version");
});

it("recovers from malformed synthetic mod proposals while protecting entered unsaved workspace edits", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "mod-gen "));
  const pin = await t3Fixture(root.path);
  const engine = createSourceEditions(root.path, pin);
  await engine.ensureTools(async () => true);
  const workspace = await engine.prepare();
  const theme = NodePath.join(workspace, "apps/web/src/theme.css");
  const index = NodePath.join(workspace, "apps/web/src/index.css");

  await NodeFSP.writeFile(theme, ".card { color: red; }\n");
  await engine.preview(await engine.diff());
  await engine.save();
  const [savedEntry] = await history(workspace);
  expect(savedEntry?.kind).toBe("edit");

  // User enters an unsaved edit in another file; synthetic listing generation & recovery must preserve it.
  const entered = "body { margin: 8px; }\n";
  await NodeFSP.writeFile(index, entered);

  const folder = NodePath.join(workspace, ".agent-native-proposal");
  const read = () => readModProposal(workspace, "t3", pin);

  // Missing proposal returns undefined cleanly.
  expect(await read()).toBeUndefined();

  // Malformed mod.json (`null`), then malformed listing.json (`null`), then truncated tile.
  await NodeFSP.mkdir(folder, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(folder, "mod.json"), "null");
  await NodeFSP.writeFile(NodePath.join(folder, "listing.json"), "null");
  await NodeFSP.writeFile(NodePath.join(folder, "tile-1.png"), png(10));
  await NodeFSP.writeFile(NodePath.join(folder, "tile-2.png"), png(20));
  await expect(read()).rejects.toThrow("Invalid source mod");

  await propose(workspace, pin, guestVersion, "t3", savedEntry!.patch, [savedEntry!]);
  await NodeFSP.writeFile(NodePath.join(folder, "listing.json"), "null");
  await expect(read()).rejects.toThrow("listing.json must be an object");

  await propose(workspace, pin, guestVersion, "t3", savedEntry!.patch, [savedEntry!]);
  await NodeFSP.writeFile(NodePath.join(folder, "tile-2.png"), png(20).subarray(0, 32));
  await expect(read()).rejects.toThrow("tile-2.png");

  // Mixed proposal trying to smuggle the entered unsaved edit fails.
  const unsavedDiff = await engine.diff();
  await propose(workspace, pin, guestVersion, "t3", unsavedDiff, [savedEntry!]);
  await expect(read()).rejects.toThrow("Mixed proposal");

  // Recovery: synthetic model writes a clean proposal for the saved change; concurrent delayed reads agree.
  await propose(workspace, pin, guestVersion, "t3", savedEntry!.patch, [savedEntry!]);
  const [one, two] = await Promise.all([read(), read()]);
  expect(one).toEqual(two);
  expect(one?.mod.patch).toContain("color: red");
  expect(one?.mod.patch).not.toContain("margin: 8px");
  expect(await NodeFSP.readFile(index, "utf8")).toBe(entered);
});
