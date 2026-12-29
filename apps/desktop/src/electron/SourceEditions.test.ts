// oxlint-disable effecttsgo/node-builtin-import -- Exercise real Git patches and an offline production-builder fixture in disposable directories.
import { createModHistory } from "./ModProposals.ts";
import { localModWorkActive } from "./LocalModActivity.ts";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { sourceModKey } from "./SourceModPackage.ts";
import { simpleSidebar } from "./PackagedT3.ts";
import { serverEntry } from "./T3Server.ts";
import { preimages } from "./modPreimages.ts";
import { createSourceEditions } from "./SourceEditions.ts";
import { createCommunitySafety, patchSha } from "./CommunitySafety.ts";

const fixture = vi.hoisted(() => ({
  origin: "",
  beforeBuild: vi.fn(async () => {}),
  hasGit: vi.fn(async () => true),
}));
vi.mock("./T3BuildTools.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./T3BuildTools.ts")>()),
  createT3BuildTools: (_root: string, env: NodeJS.ProcessEnv) => ({
    ensure: async () => {},
    hasGit: fixture.hasGit,
    command: async (program: string) => {
      if (program.endsWith("/.bin/vp")) await fixture.beforeBuild();
      return {
        program: program === "pnpm" ? NodePath.join(fixture.origin, "fixture-pnpm") : program,
        env,
      };
    },
  }),
}));
// Substitute a local origin and simulate macOS without developer tools during local replay.
vi.mock("node:child_process", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:child_process")>();
  const remote = "https://github.com/pingdotgg/t3code.git";
  return {
    ...real,
    execFile(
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
      return real.execFile(command, translated, options, callback);
    },
  };
});

const file = "apps/web/src/Example.ts";
const addition = (path = file) => `diff --git a/${path} b/${path}
new file mode 100644
--- /dev/null
+++ b/${path}
@@ -0,0 +1 @@
+export const title = "First";
`;

const builder = '#!/bin/sh\nset -eu\nmkdir "$3"\ncat src/index.css > "$3/index.html"\n';

async function setup(
  root: string,
  initial = "body {}\n",
  files: Readonly<Record<string, string>> = {},
) {
  const origin = NodePath.join(root, "upstream");
  fixture.origin = origin;
  const git = (cwd: string, ...args: string[]) =>
    NodeChildProcess.execFileSync(
      "git",
      [
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@localhost",
        ...args,
      ],
      { cwd, encoding: "utf8" },
    ).trim();
  const web = NodePath.join(origin, "apps/web");
  const bin = NodePath.join(web, "node_modules/.bin");
  await NodeFSP.mkdir(NodePath.join(web, "src"), { recursive: true });
  await NodeFSP.mkdir(bin, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(origin, "git-upload-pack"), "#!/bin/sh\nexit 1\n", {
    mode: 0o755,
  });
  await NodeFSP.writeFile(NodePath.join(web, "vite.config.ts"), "// pinned\n");
  for (const [path, text] of Object.entries(files)) {
    await NodeFSP.mkdir(NodePath.dirname(NodePath.join(origin, path)), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(origin, path), text);
    if (path.endsWith("/vp")) await NodeFSP.chmod(NodePath.join(origin, path), 0o755);
  }
  git(origin, "init", "--quiet");
  await NodeFSP.writeFile(NodePath.join(origin, ".env.example"), "PUBLIC_SETTING=test");
  git(origin, "add", "--force", ".env.example");
  git(origin, "commit", "--quiet", "--allow-empty", "--no-gpg-sign", "-m", "older history");
  async function update(css: string, script: string | null = builder) {
    await NodeFSP.writeFile(NodePath.join(web, "src/index.css"), css);
    if (script === null) {
      await NodeFSP.rm(NodePath.join(bin, "vp"));
      await NodeFSP.rm(NodePath.join(web, "node_modules/vite-plus"), { recursive: true });
    } else {
      await NodeFSP.writeFile(NodePath.join(bin, "vp"), script, { mode: 0o755 });
      const target = NodePath.join(web, "node_modules/vite-plus/bin");
      await NodeFSP.mkdir(target, { recursive: true });
      await NodeFSP.writeFile(
        NodePath.join(target, "../package.json"),
        '{"bin":{"vp":"./bin/vp"}}',
      );
      await NodeFSP.writeFile(NodePath.join(target, "vp"), script);
    }
    git(origin, "add", "--force", "apps");
    git(origin, "commit", "--quiet", "--no-gpg-sign", "-m", "fixture");
    return git(origin, "rev-parse", "HEAD");
  }
  const pin = await update(initial);
  const engine = createSourceEditions(root, pin);
  await engine.ensureTools(async () => true);
  const cwd = await engine.prepare();
  expect(cwd).toBe(NodePath.join(root, "workspace"));
  const css = NodePath.join(cwd, "apps/web/src/index.css");
  const localGit = (...args: string[]) => git(cwd, ...args);
  return { engine, cwd, css, pin, update, localGit };
}

it("builds an edition's own server only when a change leaves apps/web", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "t3 editions "),
  );
  const tool = '#!/bin/sh\nset -eu\nmkdir "$3"\ncat ../../.env > "$3/bin.mjs"\n';
  const { engine } = await setup(root.path, "body {}\n", {
    "apps/server/src/Flag.ts": "export const stock = true;\n",
    "apps/server/node_modules/.bin/vp": tool,
    "apps/server/node_modules/vite-plus/package.json": '{"bin":{"vp":"./bin/vp"}}',
    "apps/server/node_modules/vite-plus/bin/vp": tool,
  });
  await engine.preview(await engine.apply(addition(), true));
  const webOnly = await engine.save();
  await expect(NodeFSP.stat(serverEntry(webOnly))).rejects.toMatchObject({ code: "ENOENT" });
  await engine.preview(await engine.apply(addition("apps/server/src/Mod.ts")));
  const full = await engine.save();
  expect(await NodeFSP.readFile(serverEntry(full), "utf8")).toBe("PUBLIC_SETTING=test");
  expect(await engine.current()).toBe(full);
});

it("retains the reviewed build and replays added and edited files through discard and rollback", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "t3 editions "),
  );
  const fresh = createSourceEditions(root.path);
  expect(await fresh.diff()).toBe("");
  expect(await fresh.latestDiff()).toBe("");
  expect((await fresh.status()).prepared).toBe(false);
  const { engine, cwd, css, pin } = await setup(root.path);
  expect(await engine.diff()).toBe("");
  await engine.apply(addition());
  await NodeFSP.writeFile(css, "body { color: red; }\n");
  const patch = await engine.diff();
  expect(patch).toContain("Example.ts");
  expect(patch).toContain("color: red");
  await expect(engine.discard("stale")).rejects.toThrow("Review it again");
  await expect(engine.apply(addition("apps/web/src/Other.ts"), true)).rejects.toThrow("draft");
  expect(await engine.diff()).toBe(patch);
  await engine.discard(patch);
  expect(await engine.diff()).toBe("");
  await engine.apply(patch);
  await expect(engine.preview("outdated")).rejects.toThrow("Review it again");
  const first = await engine.preview(patch);
  await NodeFSP.appendFile(css, "/* more */\n");
  await expect(engine.preview(patch)).rejects.toThrow("Review it again");
  expect((await engine.status()).preview).toBe(true);
  await expect(engine.save()).rejects.toThrow("changed");
  await expect(engine.current()).resolves.toBeUndefined();
  await NodeFSP.writeFile(css, "body { color: red; }\n");
  expect(await engine.save()).toBe(first);
  const reopened = createSourceEditions(root.path, pin);
  expect(await reopened.current()).toBe(first);
  expect(await reopened.latestDiff()).toBe(patch);
  expect(await reopened.diff()).toBe("");
  await NodeFSP.appendFile(css, "/* new */\n");
  await expect(reopened.rollback()).rejects.toThrow("Discard");
  const second = await reopened.preview();
  await NodeFSP.appendFile(NodePath.join(second, "index.html"), "changed");
  await expect(reopened.save()).rejects.toThrow("changed");
  expect(await reopened.current()).toBe(first);
  const next = await reopened.preview();
  expect(await reopened.save()).toBe(next);
  expect(await reopened.rollback()).toBe(first);
  expect(await reopened.diff()).toBe("");
  expect(await reopened.rollback()).toBeUndefined();
  expect(await reopened.status()).toEqual({
    prepared: true,
    preview: false,
    saved: false,
    canRollback: false,
  });
  expect(await NodeFSP.readFile(css, "utf8")).toBe("body {}\n");
  await expect(NodeFSP.stat(NodePath.join(cwd, file))).rejects.toMatchObject({ code: "ENOENT" });
});

it("replaces a kept team revision through review and restores it on rollback", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-team-"));
  const { engine, cwd, pin } = await setup(root.path);
  const first = await engine.apply(addition(), true);
  await engine.preview(first);
  await engine.save();
  const reopened = createSourceEditions(root.path, pin);
  const second = addition().replace("First", "Second");
  const key = sourceModKey({ app: "t3", base: pin, patch: first });
  const lineage = "author@example.test\ntitle";
  expect(await reopened.teamUpdatePatch(second, { lineage, supersedesKey: "0".repeat(64) })).toBe(
    second,
  );
  const review = await reopened.teamUpdatePatch(second, { lineage, supersedesKey: key });
  expect(await reopened.diff()).toBe("");
  const change = await reopened.apply(review, true);
  expect(change).toBe(review);
  expect(change).toContain('-export const title = "First"');
  expect(change).toContain('+export const title = "Second"');
  await reopened.preview(change);
  await reopened.save();
  expect(await NodeFSP.readFile(NodePath.join(cwd, file), "utf8")).toContain("Second");
  await reopened.rollback();
  expect(await NodeFSP.readFile(NodePath.join(cwd, file), "utf8")).toContain("First");
});

it("reviews a team release after a skipped one against the revision actually kept", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-skip-"));
  const { engine, pin } = await setup(root.path);
  const lineage = "author@example.test\ntitle";
  // A shared package carries the author's normalized diff, so install that exact text.
  const first = await engine.apply(addition(), true);
  expect(await engine.teamUpdatePatch(first, { lineage })).toBe(first);
  await engine.preview(first);
  await engine.save();
  const reopened = createSourceEditions(root.path, pin);
  const third = addition().replace("First", "Third");
  const skipped = sourceModKey({ app: "t3", base: pin, patch: addition().replace("First", "2nd") });
  // Another mod never inherits this one's history.
  expect(
    await reopened.teamUpdatePatch(third, {
      lineage: "author@example.test\nother",
      supersedesKey: skipped,
    }),
  ).toBe(third);
  const review = await reopened.teamUpdatePatch(third, { lineage, supersedesKey: skipped });
  expect(review).toContain('-export const title = "First"');
  expect(review).toContain('+export const title = "Third"');
});

it("rejects mixed, out-of-scope and link edits before writing files or executing the builder", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "t3 editions "),
  );
  const { engine, cwd, css } = await setup(root.path);
  for (const patch of [
    "",
    "echo ignored\n" + addition(),
    addition() + "extra command\n",
    addition() + addition("apps/web/build.ts"),
    addition("apps/web/src/branding.logic.ts"),
    addition("apps/web/src/package.json"),
    addition().replace("100644", "120000"),
    addition().replace("100644", "100755"),
  ]) {
    await expect(engine.apply(patch)).rejects.toThrow();
    expect(await engine.diff()).toBe("");
  }
  await NodeFSP.symlink(css, NodePath.join(cwd, file));
  await expect(engine.preview()).rejects.toThrow("regular source");
  await NodeFSP.unlink(NodePath.join(cwd, file));
  await NodeFSP.writeFile(NodePath.join(cwd, "apps/web/.env.local"), "VITE_MODE=test");
  await expect(engine.preview()).rejects.toThrow("outside");
  await NodeFSP.unlink(NodePath.join(cwd, "apps/web/.env.local"));
  await NodeFSP.writeFile(NodePath.join(cwd, "apps/web/vite.config.ts"), "// not pinned");
  await expect(engine.preview()).rejects.toThrow("outside");
  await expect(engine.save()).rejects.toThrow("Preview");
});

it("replays the entire saved tree with a three-way merge and rolls back across restarts", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3 replay "));
  const initial = "body {}\nmain {}\nfooter {}\n";
  const { engine, cwd, css, update } = await setup(root.path, initial);
  const actualChange = await engine.apply(addition(), true);
  expect(actualChange).toEqual(await engine.diff());
  await engine.preview(actualChange);
  await engine.save();
  const custom = initial.replace("body {}", "body { color: red; }");
  await NodeFSP.writeFile(css, custom);
  const latest = await engine.diff();
  await engine.preview(latest);
  const original = await engine.save();
  const complete = await engine.latestDiff();
  expect(complete).toContain("Example.ts");
  expect(await engine.shareDiff()).toBe(latest);
  expect(
    await engine.installedPatches([addition(), latest, addition("apps/web/src/Other.ts")]),
  ).toEqual([addition(), latest]);

  // Upstream edits the same hunk's context, so a two-way patch cannot apply.
  const upstream = initial.replace("footer {}", "footer { display: flex; }");
  const pin = await update(upstream);
  await update("unreviewed head\n");
  const next = createSourceEditions(root.path, pin);
  expect((await next.status()).updatePending).toBe(true);
  expect(await next.shareDiff()).toBe("");
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  fixture.beforeBuild.mockImplementationOnce(async () => {
    started.resolve();
    await resume.promise;
  });
  const replay = next.upgrade(true);
  await Promise.race([started.promise, replay]);
  try {
    expect(await next.current()).toBe(original);
  } finally {
    resume.resolve();
    await replay;
  }
  const reopened = createSourceEditions(root.path, pin);
  const merged = custom.replace("footer {}", "footer { display: flex; }");
  const current = await reopened.current();
  expect(current).not.toBe(original);
  expect(await NodeFSP.readFile(NodePath.join(current!, "index.html"), "utf8")).toBe(merged);
  const upgraded = await reopened.prepare();
  expect(upgraded).not.toBe(cwd);
  expect(await NodeFSP.readFile(NodePath.join(upgraded, file), "utf8")).toContain("First");
  expect(await reopened.diff()).toBe("");
  expect(await reopened.latestDiff()).toContain("Example.ts");
  expect(await reopened.latestDiff()).toContain("color: red");
  expect(await reopened.shareDiff()).toBe("");
  expect(await reopened.installedPatches([addition()])).toEqual([addition()]);
  expect((await reopened.status()).updatePending).toBeFalsy();
  await reopened.upgrade();
  expect(await reopened.current()).toBe(current);
  await NodeFSP.appendFile(css, "/* old editor */\n");
  await expect(reopened.rollback()).rejects.toThrow("draft");
  expect(await reopened.current()).toBe(current);
  await NodeFSP.writeFile(css, custom);
  expect(await reopened.rollback()).toBe(original);
  const restored = createSourceEditions(root.path, pin);
  expect(await restored.prepare()).toBe(cwd);
  expect(await restored.latestDiff()).toBe(complete);
  expect(await restored.diff()).toBe("");
  expect(await restored.current()).toBe(original);
  expect((await restored.status()).updatePending).toBe(true);
  expect((await restored.status()).skipAutomatic).toBe(true);
  expect(await restored.upgrade(true)).toBe("skipped");
  expect(await restored.current()).toBe(original);
  expect(await restored.upgrade()).toBe("updated");
  expect((await restored.status()).updatePending).toBeFalsy();
  expect(await restored.current()).not.toBe(original);
});

it("keeps the saved checkout, build and patch intact on a conflict or build failure", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "t3 conflict "),
  );
  const { engine, css, cwd, update } = await setup(root.path);
  const custom = "body { color: red; }\n";
  await NodeFSP.writeFile(css, custom);
  await engine.preview();
  const saved = await engine.save();
  const patch = await engine.latestDiff();
  const before = (await NodeFSP.readdir(root.path)).sort();
  const conflict = await update("body { color: blue; }\n");
  await expect(createSourceEditions(root.path, conflict).upgrade()).rejects.toThrow("conflict");
  const failure = await update("body {}\n", "#!/bin/sh\nexit 1\n");
  const next = createSourceEditions(root.path, failure);
  await expect(next.upgrade()).rejects.toThrow("vp failed");
  expect((await NodeFSP.readdir(root.path)).sort()).toEqual(before);
  expect(await next.prepare()).toBe(cwd);
  expect(await next.current()).toBe(saved);
  expect(await next.latestDiff()).toBe(patch);
  expect(await NodeFSP.readFile(css, "utf8")).toBe(custom);
  expect(await NodeFSP.readFile(NodePath.join(saved, "index.html"), "utf8")).toBe(custom);
  expect(await next.diff()).toBe("");
});

it("preserves drafts and staged files, including edits made during a candidate build", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3 stale "));
  const { engine, css, update, localGit } = await setup(root.path);
  await engine.apply(addition());
  await engine.preview();
  const saved = await engine.save();
  const pin = await update(
    "body { display: flex; }\n",
    builder + 'echo "/* racing edit */" >> ../../../workspace/apps/web/src/index.css\n',
  );
  const next = createSourceEditions(root.path, pin);
  await NodeFSP.appendFile(css, "/* draft */\n");
  await expect(next.upgrade()).rejects.toThrow("draft");
  expect(await next.diff()).toContain("draft");
  localGit("add", "apps/web/src/index.css");
  await NodeFSP.writeFile(css, "body {}\n");
  await expect(next.upgrade()).rejects.toThrow("staged");
  expect(localGit("diff", "--cached")).toContain("draft");
  localGit("restore", "--staged", "apps/web/src/index.css");
  await expect(next.upgrade()).rejects.toThrow("draft");
  expect(await next.diff()).toContain("racing edit");
  expect(await next.current()).toBe(saved);
  expect((await next.status()).updatePending).toBe(true);
});

it("does not publish dependent edits or report installations from a tampered edition", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3 share "));
  const { engine, cwd, update } = await setup(root.path);
  await engine.apply(addition(), true);
  await engine.preview();
  const first = await engine.save();
  expect(await engine.shareDiff()).toBe(await engine.latestDiff());
  await engine.apply(addition("apps/web/src/Other.ts"), true);
  expect(await engine.diff()).toContain("Other.ts");
  await engine.discard();
  await NodeFSP.appendFile(NodePath.join(cwd, file), "export const another = 1;\n");
  await engine.preview();
  const saved = await engine.save();
  expect(await engine.shareDiff()).toBe("");
  const patch = await engine.latestDiff();
  expect(await engine.installedPatches([patch])).toEqual([patch]);
  await NodeFSP.appendFile(NodePath.join(saved, "index.html"), "tampered");
  expect(await engine.installedPatches([patch])).toEqual([]);
  expect(await engine.shareDiff()).toBe("");
  await expect(engine.personalEdition()).rejects.toThrow("changed");
  const pin = await update("main {}\n");
  await expect(createSourceEditions(root.path, pin).upgrade()).rejects.toThrow("changed");
  expect(await engine.current()).toBe(first);
  const reopened = createSourceEditions(root.path, pin);
  await NodeFSP.rm(NodePath.join(saved, "index.html"));
  expect(await reopened.current()).toBe(first);
  await NodeFSP.appendFile(NodePath.join(cwd, file), "// in progress\n");
  await expect(reopened.rollback()).rejects.toThrow("draft");
  await NodeFSP.writeFile(
    NodePath.join(cwd, file),
    'export const title = "First";\nexport const another = 1;\n',
  );
  expect(await reopened.rollback()).toBe(first);
  expect(await reopened.diff()).toBe("");
  await NodeFSP.rm(NodePath.join(first, "index.html"));
  expect(await reopened.current()).toBeUndefined();
  await reopened.rollback();
  expect((await reopened.status()).saved).toBe(false);
});

it("leaves unprepared profiles alone and updates a clean stock workspace without saving a mod", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3 stock "));
  const untouched = createSourceEditions(root.path);
  await untouched.upgrade(true);
  await untouched.upgrade();
  expect(await NodeFSP.readdir(root.path)).toEqual([]);
  const { update, cwd } = await setup(root.path);
  const pin = await update("main {}\n");
  const next = createSourceEditions(root.path, pin);
  await expect(next.personalEdition()).rejects.toThrow("Update");
  await next.upgrade();
  expect(await next.prepare()).not.toBe(cwd);
  expect(await next.current()).toBeUndefined();
  expect(await next.diff()).toBe("");
  expect((await next.status()).updatePending).toBeFalsy();
});

it("retries an interrupted install even when pnpm left a build shim", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3 retry "));
  const { update } = await setup(root.path);
  const bin = "apps/web/node_modules/.bin/vp";
  const script = [
    "#!/bin/sh",
    "set -eu",
    "mkdir -p apps/web/node_modules/.bin",
    `if ! test -e ${bin}; then`,
    `  touch ${bin}`,
    "  echo 'interrupted setup' >&2",
    "  exit 1",
    "fi",
    `cat > ${bin} <<'BUILDER'`,
    builder.trimEnd(),
    "BUILDER",
    `chmod +x ${bin}`,
    "mkdir -p apps/web/node_modules/vite-plus/bin",
    `echo '{"bin":{"vp":"./bin/vp"}}' > apps/web/node_modules/vite-plus/package.json`,
    "touch apps/web/node_modules/vite-plus/bin/vp",
  ].join("\n");
  await NodeFSP.writeFile(NodePath.join(fixture.origin, "fixture-pnpm"), script, { mode: 0o755 });
  const nextPin = await update("body {}\n", null);
  const empty = NodePath.join(
    root.path,
    "Application Support",
    "Agent Native ".repeat(12),
    "T3 source",
  );
  const next = createSourceEditions(empty, nextPin);
  expect(await next.reviewNeedsTools()).toBe(false);
  await expect(next.prepare()).rejects.toThrow("Confirm");
  await next.ensureTools(async () => true);
  await expect(next.prepare()).rejects.toThrow("interrupted setup");
  const resumed = createSourceEditions(empty, nextPin);
  expect((await resumed.status()).prepared).toBe(false);
  fixture.hasGit.mockResolvedValueOnce(false);
  expect(await resumed.reviewNeedsTools()).toBe(true);
  expect(await resumed.reviewNeedsTools()).toBe(false);
  await resumed.ensureTools(async () => true);
  const workspace = await resumed.prepare();
  expect((await resumed.status()).prepared).toBe(true);
  await NodeFSP.writeFile(
    NodePath.join(workspace, "apps/web/src/index.css"),
    "body { color: green; }\n",
  );
  const preview = await resumed.preview(await resumed.diff());
  expect(await NodeFSP.readFile(NodePath.join(preview, "index.html"), "utf8")).toContain("green");
  await resumed.save();

  // Damage after a successful install leaves no pending marker and an executable shim.
  const saved = await resumed.current();
  const target = NodePath.join(workspace, "apps/web/node_modules/vite-plus/bin/vp");
  await NodeFSP.unlink(target);
  await NodeFSP.writeFile(
    NodePath.join(workspace, "apps/web/src/index.css"),
    "body { color: blue; }\n",
  );
  const draft = await resumed.diff();
  const reopened = createSourceEditions(empty, nextPin);
  expect((await reopened.status()).prepared).toBe(false);
  await expect(reopened.preview(draft)).rejects.toThrow("Confirm T3 setup");
  expect(await reopened.current()).toBe(saved);
  expect(await reopened.diff()).toBe(draft);
  await reopened.ensureTools(async () => true);
  const repaired = await reopened.preview(draft);
  expect(await NodeFSP.readFile(NodePath.join(repaired, "index.html"), "utf8")).toContain("blue");
  expect((await reopened.status()).prepared).toBe(true);
  expect(await reopened.current()).toBe(saved);
  expect(await reopened.diff()).toBe(draft);
});

it("offers one repair for a missing vp runtime and keeps saved work and the draft", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3 vp "));
  const { update } = await setup(root.path);
  const pin = await update(
    "body {}\n",
    `#!/bin/sh
if test -f ../../.git/failure; then
  cat ../../.git/failure >&2
  exit 1
fi
${builder}`,
  );
  await NodeFSP.writeFile(
    NodePath.join(fixture.origin, "fixture-pnpm"),
    "#!/bin/sh\necho repair >> .git/attempts\n",
    { mode: 0o755 },
  );
  const path = NodePath.join(root.path, "local");
  const engine = createSourceEditions(path, pin);
  await engine.ensureTools(async () => true);
  const workspace = await engine.prepare();
  const failure = NodePath.join(workspace, ".git/failure");
  const attempts = NodePath.join(workspace, ".git/attempts");
  const css = NodePath.join(workspace, "apps/web/src/index.css");
  await NodeFSP.writeFile(css, "body { color: green; }\n");
  await engine.preview(await engine.diff());
  const saved = await engine.save();
  await NodeFSP.writeFile(css, "body { color: blue; }\n");
  const draft = await engine.diff();
  const fail = async (message: string) => {
    await NodeFSP.writeFile(failure, message);
    await expect(engine.preview(draft)).rejects.toThrow("vp failed");
    expect(await engine.diff()).toBe(draft);
    expect(await engine.current()).toBe(saved);
  };
  await fail(
    "Cannot find module './missing' imported from src/app.ts\n at /node_modules/vite-plus/dist/bin.js",
  );
  expect((await engine.status()).prepared).toBe(true);
  const missing = "Cannot find module '/project/node_modules/vite-plus/dist/bin.js'";
  await fail(missing);
  const reopened = createSourceEditions(path, pin);
  expect((await reopened.status()).prepared).toBe(false);
  await expect(reopened.preview(draft)).rejects.toThrow("Confirm T3 setup");
  await reopened.ensureTools(async () => true);
  await expect(reopened.preview(draft)).rejects.toThrow("vp failed");
  await fail(missing);
  expect((await engine.status()).prepared).toBe(true);
  expect(await NodeFSP.readFile(attempts, "utf8")).toBe("repair\n");

  await NodeFSP.unlink(failure);
  await engine.preview(draft);
  await fail(
    "Cannot find native binding\n at /node_modules/vite-plus/binding/index.cjs\n" +
      "x".repeat(1600),
  );
  expect((await engine.status()).prepared).toBe(false);
  await engine.ensureTools(async () => true);
  await NodeFSP.unlink(failure);
  const repaired = await engine.preview(draft);
  expect(await NodeFSP.readFile(NodePath.join(repaired, "index.html"), "utf8")).toContain("blue");
  expect(await NodeFSP.readFile(attempts, "utf8")).toBe("repair\nrepair\n");
  expect(await engine.current()).toBe(saved);
  expect(await engine.diff()).toBe(draft);
});

it("recognizes saved mods across draft drift and failed preview retries", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-saved-"));
  const { engine, cwd, pin } = await setup(root.path);
  const inbox = addition("apps/web/src/Inbox.ts");
  const sidebar = addition();
  await engine.applyReviewed({
    operation: "install",
    patches: [{ id: "inbox", name: "Inbox", patch: inbox }],
    signal: new AbortController().signal,
  });
  const saved = await engine.current();
  const draft = await engine.apply(sidebar, true);
  expect(draft).not.toBe(sidebar);
  fixture.beforeBuild.mockRejectedValueOnce(new Error("build failed"));
  await expect(engine.preview(draft)).rejects.toThrow("build failed");
  expect(await engine.diff()).toBe(draft);
  expect(await engine.current()).toBe(saved);
  expect(await engine.installedPatches([inbox, sidebar])).toEqual([inbox]);
  await engine.preview(draft);
  const kept = await engine.save();

  const reopened = createSourceEditions(root.path, pin);
  expect((await reopened.status({ clientDir: saved })).reopenRequired).toBe(true);
  expect((await reopened.status({ clientDir: kept })).reopenRequired).toBeFalsy();
  const outside = NodePath.join(cwd, "notes.txt");
  await NodeFSP.writeFile(outside, "keep this draft");
  expect(await reopened.installedPatches([inbox, sidebar, draft])).toEqual([inbox, sidebar, draft]);
  await expect(reopened.diff()).rejects.toThrow("outside");
  await expect(reopened.apply(sidebar, true)).rejects.toThrow("outside");
  expect(await reopened.current()).toBe(kept);
  expect(await NodeFSP.readFile(outside, "utf8")).toBe("keep this draft");
});

it.each(["saved order", "history only"])(
  "takes a mod out by the order its neighbors went in, not the catalog's (%s)",
  async (known) => {
    await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-order-"));
    const path = "apps/web/src/list.ts";
    const { engine, cwd, pin } = await setup(root.path, undefined, {
      [path]: "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n",
    });
    const { signal } = new AbortController();
    const mod = (id: string, at: string, ...lines: string[]) => ({
      id,
      name: id,
      patch: [
        `diff --git a/${path} b/${path}`,
        `--- a/${path}`,
        `+++ b/${path}`,
        at,
        ...lines,
        "",
      ].join("\n"),
    });
    const first = mod("first", "@@ -1,2 +1,2 @@", "-one", "+uno", " two");
    // Only fits once the first one is in.
    const second = mod("second", "@@ -1,4 +1,4 @@", " uno", " two", "-three", "+tres", " four");
    const target = mod("target", "@@ -7,2 +7,2 @@", " seven", "-eight", "+ocho");
    const gone = mod("gone", "@@ -5,3 +5,3 @@", " five", "-six", "+seis", " seven");
    const mods = [first, second, target, gone].map((item) => ({
      ...item,
      id: "t3:" + NodeCrypto.hash("sha256", pin + item.patch),
    }));
    for (const item of mods)
      await engine.applyReviewed({ operation: "install", patches: [item], signal });
    await engine.applyReviewed({
      operation: "remove",
      patches: [mods[3]!],
      installed: mods.slice(0, 3).map((item) => item.patch),
      signal,
    });
    if (known === "history only") {
      const file = NodePath.join(root.path, "editions.json");
      const state = JSON.parse(await NodeFSP.readFile(file, "utf8"));
      expect(state.saved.order).toEqual(mods.slice(0, 3).map((item) => item.id));
      delete state.saved.order;
      await NodeFSP.writeFile(file, JSON.stringify(state));
    }
    const cold = createSourceEditions(root.path, pin);
    await cold.applyReviewed({
      operation: "remove",
      patches: [mods[2]!],
      // The catalog's order is the other way round, and it still lists the one that is gone.
      installed: [gone.patch, second.patch, first.patch],
      signal,
    });
    expect(await NodeFSP.readFile(NodePath.join(cwd, path), "utf8")).toBe(
      "uno\ntwo\ntres\nfour\nfive\nsix\nseven\neight\n",
    );
  },
);

it("commits a reviewed batch once, isolates conflicts, removes one and undoes after restart", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "reviewed-t3-"),
  );
  const { engine, pin, css } = await setup(root.path);
  const patch =
    "diff --git a/apps/web/src/index.css b/apps/web/src/index.css\n--- a/apps/web/src/index.css\n+++ b/apps/web/src/index.css\n@@ -1 +1 @@\n-body {}\n+body { color: red; }\n";
  const primary = { id: "a", name: "Colors", patch };
  const other = { id: "b", name: "Example", patch: addition() };
  const change = {
    operation: "install" as const,
    patches: [primary, other],
    signal: new AbortController().signal,
  };
  fixture.beforeBuild.mockClear();
  await engine.applyReviewed(change);
  expect(fixture.beforeBuild).toHaveBeenCalledTimes(1);
  const dist = (await engine.current())!;
  expect(await NodeFSP.readFile(NodePath.join(dist, "index.html"), "utf8")).toContain("red");
  const cold = createSourceEditions(root.path, pin);
  expect(await cold.installedPatches([patch, other.patch])).toEqual([patch, other.patch]);
  await expect(
    cold.applyReviewed({
      ...change,
      patches: [{ ...primary, patch: patch.replace("red", "blue") }],
    }),
  ).rejects.toThrow("conflicts");
  expect(await cold.current()).toBe(dist);
  fixture.beforeBuild.mockRejectedValueOnce(new Error("disk full"));
  await expect(
    cold.applyReviewed({ ...change, operation: "remove", patches: [primary] }),
  ).rejects.toThrow("disk full");
  expect(await cold.current()).toBe(dist);
  expect(await cold.diff()).toBe("");
  await cold.applyReviewed({ ...change, operation: "remove", patches: [primary] });
  expect(await cold.installedPatches([patch, other.patch])).toEqual([other.patch]);
  await cold.applyReviewed({ ...change, operation: "undo", patches: [] });
  expect(await cold.current()).toBe(dist);
  await NodeFSP.writeFile(css, "user work");
  await expect(
    cold.applyReviewed({ ...change, operation: "remove", patches: [primary] }),
  ).rejects.toThrow("draft");
  expect(await NodeFSP.readFile(css, "utf8")).toBe("user work");
});

/** The lines the shipped patches expect to find, with unique lines between them. */
function sourceOf(patches: readonly string[]) {
  const files: Record<string, string[]> = {};
  for (const diff of patches.flatMap((patch) => patch.split(/^diff --git /m).slice(1))) {
    if (diff.includes("\n--- /dev/null\n")) continue;
    const lines = (files[diff.slice(2, diff.indexOf(" b/"))] ??= []);
    for (const hunk of diff.split(/^@@ -/m).slice(1))
      for (const [i, line] of hunk
        .split("\n")
        .slice(1, -1)
        .filter((text) => !/^[+\\]/.test(text))
        .entries())
        lines[Number.parseInt(hunk, 10) - 1 + i] = line.slice(1);
  }
  return Object.fromEntries(
    Object.entries(files).map(([path, lines]) => [
      path,
      Array.from(lines, (line, i) => line ?? `gap ${i}`).join("\n") + "\n",
    ]),
  );
}

it.each([0, 1])(
  "removes either of two shipped T3 mods while the other stays (%i)",
  async (removed) => {
    await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-pair-"));
    const mods = await Promise.all(
      ["agent-inbox", "simple-sidebar"].map(async (id) => ({
        id,
        name: id,
        patch: await NodeFSP.readFile(
          new URL(`../../../../agent-native/upstream/mods/t3/${id}/changes.patch`, import.meta.url),
          "utf8",
        ),
      })),
    );
    const patches = mods.map((mod) => mod.patch);
    const { engine } = await setup(root.path, undefined, sourceOf(patches));
    const { signal } = new AbortController();
    for (const [i, mod] of mods.entries()) {
      await engine.applyReviewed({ operation: "install", patches: [mod], signal });
      expect(await engine.installedPatches(patches)).toEqual(patches.slice(0, i + 1));
    }
    const other = mods[1 - removed]!;
    const change = { patches: [mods[removed]!], installed: [other.patch], signal };
    await engine.applyReviewed({ ...change, operation: "remove" });
    expect(await engine.installedPatches(patches)).toEqual([other.patch]);
    await engine.applyReviewed({ operation: "undo", patches: [], signal });
    expect(await engine.installedPatches(patches)).toEqual(patches);
  },
);

it("recovers an exact interrupted install on restart but never cleans a later user edit", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "reviewed-crash-"),
  );
  const { engine, pin, localGit, css } = await setup(root.path);
  const journal = NodePath.join(root.path, "editions.json");
  const body = JSON.parse(await NodeFSP.readFile(journal, "utf8"));
  const patch = addition();
  await engine.apply(patch);
  localGit("add", file);
  const pendingTree = localGit("write-tree");
  localGit("restore", "--staged", file);
  await NodeFSP.writeFile(journal, JSON.stringify({ ...body, pendingTree }));
  const fresh = createSourceEditions(root.path, pin);
  const request = {
    operation: "install" as const,
    patches: [{ id: "a", name: "Example", patch }],
    signal: new AbortController().signal,
  };
  await NodeFSP.writeFile(css, "newer");
  await expect(fresh.applyReviewed(request)).rejects.toThrow("draft");
  expect(await NodeFSP.readFile(css, "utf8")).toBe("newer");
  await NodeFSP.writeFile(css, "body {}\n");
  await fresh.applyReviewed(request);
  expect(await fresh.diff()).toBe("");
  expect(await fresh.installedPatches([patch])).toEqual([patch]);
});

it("isolates an adaptation until the exact suggestion is reviewed and rejects edits made during review", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "adapt-t3-"));
  const { engine, css, pin } = await setup(root.path);
  const mods = [
    {
      app: "t3" as const,
      version: 1 as const,
      base: pin,
      name: "Demo",
      instructions: "Keep existing work",
      patch: addition(),
      goal: "A new label",
      acceptanceChecks: ["Verify label"],
    },
  ];
  const largeMods = [
    { ...mods[0]!, patch: addition().replace("First", "x".repeat(70_000) + "last hunk") },
  ];
  const large = await engine.adapt({ action: "reviewedAdapt", mods: largeMods });
  const copy = large.candidate!.workspace;
  try {
    const ref = ".agent-native-mod-reference.md";
    expect(large.prompt).toContain(ref);
    const file = NodePath.join(copy, ref);
    expect((await NodeFSP.readFile(file, "utf8")).includes("last hunk")).toBe(true);
    await NodeFSP.appendFile(file, "changed");
    await expect(
      engine.adapt({
        action: "reviewedInspect",
        candidate: large.candidate,
        mods: largeMods,
      }),
    ).rejects.toThrow("disallowed");
  } finally {
    await NodeFSP.rm(copy, { recursive: true, force: true });
  }
  const request = await engine.adapt({ action: "reviewedAdapt", mods });
  expect(request.prompt).toContain("Verify label");
  const candidate = request.candidate!;
  try {
    expect(await NodeFSP.readdir(candidate.workspace)).toEqual(["apps"]);
    const file = NodePath.join(candidate.workspace, "apps/web/src/index.css");
    expect(await NodeFSP.readFile(file, "utf8")).toBe("body {}\n");
    const review = () => engine.adapt({ action: "reviewedInspect", mods, candidate });
    await expect(review()).resolves.toEqual({ patch: "" });
    await expect(
      engine.adapt({ action: "reviewedApply", mods, candidate, expected: "" }),
    ).rejects.toThrow("no changes");
    await NodeFSP.writeFile(file, "body { color: green; }\n");
    const expected = (await review()).patch!;
    expect(expected).toContain("color: green");
    const stage = () => engine.adapt({ action: "reviewedStage", candidate, mods, expected });
    expect(await engine.diff()).toBe("");
    await NodeFSP.writeFile(file, "body { color: red; }\n");
    await expect(stage()).rejects.toThrow("changed");
    await NodeFSP.writeFile(file, "body { color: green; }\n");
    const outside = NodePath.join(candidate.workspace, "unexpected.txt");
    await NodeFSP.writeFile(outside, "do not remove");
    await expect(stage()).rejects.toThrow("disallowed");
    expect(await NodeFSP.readFile(outside, "utf8")).toBe("do not remove");
    await NodeFSP.unlink(outside);
    await NodeFSP.writeFile(css, "unrelated draft");
    await expect(stage()).rejects.toThrow();
    expect(await NodeFSP.readFile(css, "utf8")).toBe("unrelated draft");
    await NodeFSP.writeFile(css, "body {}\n");
    expect((await stage()).staged).toBe(true);
    expect(await engine.diff()).toBe(expected);
    const workspace = NodePath.join(root.path, "workspace");
    const apply = () => engine.applyDraft(workspace, expected);
    await expect(engine.applyDraft(workspace + "-old", expected)).rejects.toThrow("workspace");
    await expect(engine.applyDraft(workspace, "stale")).rejects.toThrow("changed");
    fixture.beforeBuild.mockRejectedValueOnce(new Error("interrupted"));
    await expect(apply()).rejects.toThrow("interrupted");
    expect(await engine.current()).toBeUndefined();
    expect(await engine.diff()).toBe(expected);
    await apply();
    const dist = (await engine.current())!;
    expect(await NodeFSP.readFile(NodePath.join(dist, "index.html"), "utf8")).toContain("green");
    expect(await engine.diff()).toBe("");
    await engine.rollback();
    expect(await NodeFSP.readFile(css, "utf8")).toBe("body {}\n");
  } finally {
    await NodeFSP.rm(candidate.workspace, { recursive: true, force: true });
  }
});

async function interruptedInstall(root: string) {
  const { engine, pin, localGit, css } = await setup(root);
  await NodeFSP.writeFile(css, "body { color: red; }\n");
  await engine.preview(await engine.diff());
  await engine.save();
  const journal = NodePath.join(root, "editions.json");
  const state = async () => JSON.parse(await NodeFSP.readFile(journal, "utf8"));
  const saved = await state();
  await engine.apply(addition());
  localGit("add", file, "apps/web/src/index.css");
  const pendingTree = localGit("write-tree");
  localGit("restore", "--staged", file, "apps/web/src/index.css");
  await NodeFSP.writeFile(journal, JSON.stringify({ ...saved, pendingTree }));
  return { fresh: createSourceEditions(root, pin), css, localGit, pin, state, pendingTree };
}

it("recovers an interrupted reviewed install before a cold rollback", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-recover-"));
  const { fresh, css, state } = await interruptedInstall(root.path);
  await fresh.rollback();
  expect(await NodeFSP.readFile(css, "utf8")).toBe("body {}\n");
  expect(await fresh.diff()).toBe("");
  expect((await state()).pendingTree).toBeUndefined();
});

it("hides an interrupted install from review and keeps the saved edition", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-recover-"));
  const { fresh, css, state, pin, pendingTree } = await interruptedInstall(root.path);
  await expect(
    fresh.restorePersonal({ base: pin, patch: "" }, await fresh.latestDiff()),
  ).rejects.toThrow();
  expect((await state()).pendingTree).toBe(pendingTree);
  expect(await fresh.diff()).toBe("");
  expect(await NodeFSP.readFile(css, "utf8")).toBe("body { color: red; }\n");
  expect((await state()).pendingTree).toBeUndefined();
});

it("preserves edits after an interrupted install until the reviewed draft is discarded", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-recover-"));
  const { fresh, css, state, pendingTree } = await interruptedInstall(root.path);
  await NodeFSP.writeFile(css, "newer user draft\n");
  const draft = await fresh.diff();
  expect(draft).toContain("newer user draft");
  await expect(fresh.rollback()).rejects.toThrow("draft");
  await expect(fresh.discard("")).rejects.toThrow("changed");
  expect(await NodeFSP.readFile(css, "utf8")).toBe("newer user draft\n");
  expect((await state()).pendingTree).toBe(pendingTree);
  await fresh.discard(draft);
  expect((await state()).pendingTree).toBeUndefined();
  expect(await fresh.diff()).toBe("");
});

it("preserves a staged tree after interruption and can adapt when the saved checkout is restored", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-recover-"));
  const { fresh, localGit, pin, state } = await interruptedInstall(root.path);
  localGit("add", file);
  expect(await fresh.diff()).toContain(file);
  await expect(fresh.rollback()).rejects.toThrow("staged");
  expect(localGit("diff", "--cached", "--name-only")).toBe(file);
  localGit("restore", "--staged", file);
  await NodeFSP.unlink(NodePath.join(root.path, "workspace", file));
  const result = await fresh.adapt({
    action: "reviewedAdapt",
    mods: [
      {
        app: "t3",
        version: 1,
        base: pin,
        name: "Example",
        instructions: "Keep existing work",
        patch: addition(),
      },
    ],
  });
  expect(result.candidate).toBeDefined();
  await NodeFSP.rm(result.candidate!.workspace, { recursive: true, force: true });
  expect((await state()).pendingTree).toBeUndefined();
});

it("removes scratch folders a killed build or setup left behind and keeps saved editions", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-scratch-"));
  const { engine, css, pin } = await setup(root.path);
  await NodeFSP.writeFile(css, "body { color: red; }\n");
  await engine.preview(await engine.diff());
  const saved = await engine.save();
  const scratch = async () =>
    (await NodeFSP.readdir(root.path)).filter((name) => /^(edition|install|fetch)-/.test(name));
  const started = Promise.withResolvers<void>();
  const dead = Promise.withResolvers<void>();
  // The launcher exits while the reviewed build runs, so its own cleanup never happens.
  fixture.beforeBuild.mockImplementationOnce(async () => {
    started.resolve();
    await dead.promise;
  });
  const killed = engine.applyReviewed({
    operation: "install",
    patches: [{ id: "a", name: "Example", patch: addition() }],
    signal: new AbortController().signal,
  });
  await started.promise;
  await NodeFSP.mkdir(NodePath.join(root.path, "install-Ab12Cd", "store"), { recursive: true });
  expect(await scratch()).toHaveLength(3);
  const relaunched = createSourceEditions(root.path, pin);
  await relaunched.ensureTools(async () => true);
  await relaunched.prepare();
  expect(await scratch()).toEqual([NodePath.basename(NodePath.dirname(saved))]);
  expect(await relaunched.current()).toBe(saved);
  expect(await relaunched.diff()).toBe("");
  expect(await NodeFSP.readFile(css, "utf8")).toBe("body { color: red; }\n");
  dead.reject(new Error("exited"));
  await expect(killed).rejects.toThrow();
});

it("blocks automatic restart during a manual build but not an idle preview", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "manual-build-"),
  );
  const { engine, css } = await setup(root.path);
  await NodeFSP.writeFile(css, "body { color: blue; }\n");
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  fixture.beforeBuild.mockImplementationOnce(async () => {
    started.resolve();
    await release.promise;
  });
  const build = engine.preview(await engine.diff());
  await started.promise;
  const busy = localModWorkActive();
  release.resolve();
  await build;
  expect(busy).toBe(true);
  expect((await engine.status()).preview).toBe(true);
  expect(localModWorkActive()).toBe(false);
  await expect(engine.preview("stale")).rejects.toThrow("Review");
  expect(localModWorkActive()).toBe(false);
});

it("updates just the reviewed version, preserves the last build on failure and supports Undo after restart", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3 update "));
  const { engine, cwd, css, pin } = await setup(root.path);
  const old = { id: "t3:old", name: "Sidebar", patch: addition() };
  const replacement = { id: "t3:new", patch: addition().replace("First", "Second") };
  const sibling = addition("apps/web/src/Inbox.ts");
  const signal = new AbortController().signal;
  const change = { operation: "update" as const, patches: [{ ...old, replacement }], signal };
  await engine.apply(old.patch);
  await engine.apply(sibling);
  await NodeFSP.writeFile(css, "body { color: coral; }\n");
  await engine.preview(await engine.diff());
  const kept = await engine.save();
  await NodeFSP.appendFile(css, "/* unfinished */\n");
  const draft = await engine.diff();
  await expect(engine.applyReviewed(change)).rejects.toThrow("draft");
  expect(await engine.diff()).toBe(draft);
  await engine.discard(draft);

  fixture.beforeBuild.mockRejectedValueOnce(new Error("offline build failed"));
  await expect(engine.applyReviewed(change)).rejects.toThrow("offline build failed");
  expect(await engine.current()).toBe(kept);
  expect(await engine.diff()).toBe("");
  const versions = [old.patch, replacement.patch, sibling];
  expect(await engine.installedPatches(versions)).toEqual([old.patch, sibling]);

  await engine.applyReviewed(change);
  const reopened = createSourceEditions(root.path, pin);
  expect(await reopened.installedPatches(versions)).toEqual([replacement.patch, sibling]);
  expect(await reopened.reviewedUndo()).toEqual([replacement.id]);
  expect(await NodeFSP.readFile(css, "utf8")).toContain("coral");
  const updated = await reopened.current();
  expect(updated).not.toBe(kept);
  await expect(reopened.applyReviewed(change)).rejects.toMatchObject({
    failure: { kind: "stale-revision" },
  });
  expect(await reopened.current()).toBe(updated);
  await reopened.applyReviewed({ operation: "undo", patches: [], signal });
  expect(await reopened.current()).toBe(kept);
  expect(await NodeFSP.readFile(NodePath.join(cwd, file), "utf8")).toContain("First");
  expect(await reopened.installedPatches(versions)).toEqual([old.patch, sibling]);
});

it("refuses an update when a newly added path already contains saved user work", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3 overlap "));
  const { engine, cwd } = await setup(root.path);
  const local = "apps/web/src/Local.ts";
  const old = { id: "t3:old", name: "Sidebar", patch: addition() };
  await engine.apply(old.patch);
  const path = NodePath.join(cwd, local);
  await NodeFSP.writeFile(path, "export const user = true;\n");
  await engine.preview(await engine.diff());
  const kept = await engine.save();
  const deletion = { id: "t3:other", patch: addition("apps/web/src/Other.ts") };
  await expect(
    engine.applyReviewed({
      operation: "update",
      patches: [{ ...old, replacement: deletion }],
      signal: new AbortController().signal,
    }),
  ).rejects.toThrow("would delete a file");
  const replacement = { id: "t3:new", patch: old.patch + addition(local) };
  await expect(
    engine.applyReviewed({
      operation: "update",
      patches: [{ ...old, replacement }],
      signal: new AbortController().signal,
    }),
  ).rejects.toThrow("overlaps your saved changes");
  expect(await engine.current()).toBe(kept);
  expect(await engine.diff()).toBe("");
  expect(await NodeFSP.readFile(path, "utf8")).toBe("export const user = true;\n");
  expect(await engine.installedPatches([old.patch, replacement.patch])).toEqual([old.patch]);
});

it("protects saved custom lines while allowing an adaptation on an unchanged neighbor", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "adapt-kept-"));
  const { engine, pin, css } = await setup(root.path, "body {}\nbutton {}\n");
  const kept = "body { color: red; }\nbutton {}\n";
  await NodeFSP.writeFile(css, kept);
  await engine.preview(await engine.diff());
  const current = await engine.save();
  const path = "apps/web/src/index.css";
  const mods = [
    {
      version: 1 as const,
      app: "t3" as const,
      base: pin,
      name: "Button",
      instructions: "Color the button.",
      patch: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,2 +1,2 @@\n body {}\n-button {}\n+button { color: blue; }\n`,
    },
  ];
  const { candidate } = await engine.adapt({ action: "reviewedAdapt", mods });
  if (!candidate) throw new Error("No candidate");
  try {
    const apply = async (text: string) => {
      await NodeFSP.writeFile(NodePath.join(candidate.workspace, path), text);
      const { patch: expected } = await engine.adapt({
        action: "reviewedInspect",
        mods,
        candidate,
      });
      return engine.adapt({ action: "reviewedApply", mods, candidate, expected });
    };
    await expect(apply(kept.replace("red", "blue"))).rejects.toThrow("replace saved changes");
    expect(await engine.current()).toBe(current);
    expect(await NodeFSP.readFile(css, "utf8")).toBe(kept);
    const next = kept.replace("button {}", "button { color: blue; }");
    expect((await apply(next)).applied).toBe(true);
    expect(await NodeFSP.readFile(css, "utf8")).toBe(next);
  } finally {
    await NodeFSP.rm(candidate.workspace, { recursive: true, force: true });
  }
});

it("automatic adaptation activates the local T3 build and removes its exact change after restart", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "adapt-t3-"));
  const { engine, pin, css } = await setup(root.path);
  const patch =
    "diff --git a/apps/web/src/index.css b/apps/web/src/index.css\n--- a/apps/web/src/index.css\n+++ b/apps/web/src/index.css\n@@ -1 +1 @@\n-body {}\n+body { color: blue; }\n";
  const target = {
    version: 1 as const,
    app: "t3" as const,
    base: pin,
    name: "Colors",
    instructions: "Change the color.",
    patch,
  };
  const mods = [target];
  const { candidate } = await engine.adapt({ action: "reviewedAdapt", mods });
  if (!candidate) throw new Error("No candidate");
  try {
    await NodeFSP.writeFile(
      NodePath.join(candidate.workspace, "apps/web/src/index.css"),
      "body { color: green; }\n",
    );
    const { patch: expected } = await engine.adapt({ action: "reviewedInspect", mods, candidate });
    const result = await engine.adapt({ action: "reviewedApply", mods, candidate, expected });
    expect(result.applied).toBe(true);
    const cold = createSourceEditions(root.path, pin);
    expect(await cold.current()).toBe(result.clientDir);
    expect(
      await NodeFSP.readFile(NodePath.join(result.clientDir!, "index.html"), "utf8"),
    ).toContain("green");
    expect(await cold.installedPatches([patch])).toEqual([patch]);
    const signal = new AbortController().signal;
    await cold.applyReviewed({
      operation: "remove",
      patches: [{ id: "t3:" + sourceModKey(target), name: target.name, patch }],
      signal,
    });
    expect(await NodeFSP.readFile(css, "utf8")).toBe("body {}\n");
    await cold.applyReviewed({ operation: "undo", patches: [], signal });
    expect(await cold.current()).toBe(result.clientDir);
    expect(await cold.installedPatches([patch])).toEqual([patch]);
  } finally {
    await NodeFSP.rm(candidate.workspace, { recursive: true, force: true });
  }
});

it("carries adapted mod receipts through unrelated Keep edits and drops them on overlapping edits", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "adapt-keep-"));
  const { engine, pin, css, cwd } = await setup(root.path);
  const patch =
    "diff --git a/apps/web/src/index.css b/apps/web/src/index.css\n--- a/apps/web/src/index.css\n+++ b/apps/web/src/index.css\n@@ -1 +1 @@\n-body {}\n+body { color: blue; }\n";
  const target = {
    version: 1 as const,
    app: "t3" as const,
    base: pin,
    name: "Colors",
    instructions: "Change the color.",
    patch,
  };
  const mods = [target];
  const { candidate } = await engine.adapt({ action: "reviewedAdapt", mods });
  if (!candidate) throw new Error("No candidate");
  try {
    await NodeFSP.writeFile(
      NodePath.join(candidate.workspace, "apps/web/src/index.css"),
      "body { color: green; }\n",
    );
    const { patch: expected } = await engine.adapt({ action: "reviewedInspect", mods, candidate });
    expect(
      (await engine.adapt({ action: "reviewedApply", mods, candidate, expected })).applied,
    ).toBe(true);
  } finally {
    await NodeFSP.rm(candidate.workspace, { recursive: true, force: true });
  }

  // An unrelated second-file edit followed by Preview -> Keep must preserve the adapted receipt.
  const other = NodePath.join(cwd, "apps/web/src/other.ts");
  await NodeFSP.writeFile(other, "export const kept = true;\n");
  await engine.preview();
  await engine.save();

  const cold = createSourceEditions(root.path, pin);
  expect(await cold.installedPatches([patch])).toEqual([patch]);
  const signal = new AbortController().signal;
  await cold.applyReviewed({
    operation: "remove",
    patches: [{ id: "t3:" + sourceModKey(target), name: target.name, patch }],
    signal,
  });
  expect(await NodeFSP.readFile(css, "utf8")).toBe("body {}\n");
  expect(await NodeFSP.readFile(other, "utf8")).toBe("export const kept = true;\n");

  // Restore the adapted edition, then make an overlapping edit to index.css -> Keep must drop the stale receipt.
  await cold.applyReviewed({ operation: "undo", patches: [], signal });
  expect(await cold.installedPatches([patch])).toEqual([patch]);
  await NodeFSP.writeFile(css, "body { color: purple; }\n");
  await cold.preview();
  await cold.save();
  expect(await createSourceEditions(root.path, pin).installedPatches([patch])).toEqual([]);
});

it("applies, recognizes, and removes an adapted mod on a drifted T3 revision", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "adapt-drift-"),
  );
  const { cwd, update } = await setup(root.path);
  const newerPin = await update("body {}\n", builder + "# next build\n");
  const drifted = createSourceEditions(root.path, newerPin);
  expect((await drifted.status()).updatePending).toBe(true);
  const patch =
    "diff --git a/apps/web/src/index.css b/apps/web/src/index.css\n--- a/apps/web/src/index.css\n+++ b/apps/web/src/index.css\n@@ -1 +1 @@\n-body { margin: 0; }\n+body { margin: 0; color: blue; }\n";
  const target = {
    version: 1 as const,
    app: "t3" as const,
    base: newerPin,
    name: "Colors",
    instructions: "Change the color.",
    patch,
  };
  const mods = [target];
  const { candidate } = await drifted.adapt({ action: "reviewedAdapt", mods });
  if (!candidate) throw new Error("No candidate");
  try {
    await NodeFSP.writeFile(
      NodePath.join(candidate.workspace, "apps/web/src/index.css"),
      "body { color: teal; }\n",
    );
    const { patch: expected } = await drifted.adapt({ action: "reviewedInspect", mods, candidate });
    const result = await drifted.adapt({ action: "reviewedApply", mods, candidate, expected });
    expect(result.applied).toBe(true);
  } finally {
    await NodeFSP.rm(candidate.workspace, { recursive: true, force: true });
  }
  expect(await NodeFSP.readFile(NodePath.join(cwd, "apps/web/src/index.css"), "utf8")).toBe(
    "body { color: teal; }\n",
  );
  expect(await createSourceEditions(root.path, newerPin).installedPatches([patch])).toEqual([
    patch,
  ]);
  expect(await drifted.upgrade()).toBe("updated");
  const reopened = createSourceEditions(root.path, newerPin);
  expect(await reopened.installedPatches([patch])).toEqual([patch]);
  const css = NodePath.join(await reopened.prepare(), "apps/web/src/index.css");
  await reopened.applyReviewed({
    operation: "remove",
    patches: [{ id: "t3:" + sourceModKey(target), name: target.name, patch }],
    signal: new AbortController().signal,
  });
  expect(await NodeFSP.readFile(css, "utf8")).toBe("body {}\n");
});

it("rebuilds saved production without consuming T3 rollback or including a second edit", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-rebuild-"));
  const { engine, cwd, css, pin } = await setup(root.path);
  await expect(engine.rebuild()).rejects.toThrow("reviewing");
  await engine.apply(addition(), true);
  const previous = await engine.applyDraft(cwd, await engine.diff());
  await NodeFSP.writeFile(css, "body { color: green; }\n");
  const patch = await engine.diff();
  const saved = await engine.applyDraft(cwd, patch);
  expect(await engine.shareDiff()).toBe(patch);
  fixture.beforeBuild.mockImplementationOnce(async () => {
    await NodeFSP.appendFile(css, "/* second edit */\n");
  });
  await expect(engine.rebuild()).rejects.toThrow("changed");
  expect(await engine.current()).toBe(saved);
  await expect(engine.rebuild()).rejects.toThrow("draft");
  expect(await engine.diff()).toContain("second edit");
  await engine.discard(await engine.diff());
  const rebuilt = await engine.rebuild();
  expect(rebuilt).not.toBe(saved);
  const cold = createSourceEditions(root.path, pin);
  expect(await cold.current()).toBe(rebuilt);
  expect(await cold.shareDiff()).toBe(patch);
  expect(await cold.rollback()).toBe(previous);
  expect(await NodeFSP.readFile(css, "utf8")).toBe("body {}\n");
  expect(await cold.latestDiff()).toContain("Example.ts");
});

it("never reports a clean history when the private snapshot is locked", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-history-"));
  const { engine, cwd, css, pin } = await setup(root.path);
  await NodeFSP.writeFile(css, "body { color: blue; }\n");
  const lock = NodePath.join(cwd, ".git", "draft.index.lock");
  await NodeFSP.writeFile(lock, "");
  await expect(engine.checkpoints()).rejects.toThrow();
  await NodeFSP.unlink(lock);
  const reopened = createSourceEditions(root.path, pin);
  expect((await reopened.checkpoints()).dirty).toBe(true);
  expect(await NodeFSP.readFile(css, "utf8")).toContain("blue");
});

it("retires a withdrawn T3 trial without deleting later edits", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "edited-trial-"),
  );
  const { engine, css } = await setup(root.path);
  const patch = await engine.apply(addition(), true);
  await engine.preview(patch);
  await NodeFSP.appendFile(css, "/* my edit */\n");
  await expect(engine.discard("stale")).rejects.toThrow("changed");
  expect((await engine.status()).preview).toBe(true);
  await expect(engine.discard(patch)).resolves.toMatchObject({ dirty: true });
  expect((await engine.status()).preview).toBe(false);
  expect(await engine.diff()).toContain("my edit");
});

it("rejects a T3 preview withdrawn while building and preserves the draft", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "preview-block-"),
  );
  const { pin } = await setup(root.path);
  const revision = "c".repeat(40);
  let revoked: string[] = [];
  const safety = createCommunitySafety(root.path, async () => ({ status: 200, json: { revoked } }));
  const engine = createSourceEditions(root.path, pin, undefined, safety);
  const patch = await engine.apply(addition(), true);
  await safety.begin("t3", { title: "Theme", sha: patchSha(patch), revision });
  await safety.check(patch, (await safety.pending("t3"))!);
  fixture.beforeBuild.mockImplementationOnce(async () => {
    revoked = [revision];
  });
  await expect(engine.preview(patch)).rejects.toThrow("blocked");
  expect(await engine.diff()).toBe(patch);
  expect((await engine.status()).preview).toBe(false);
});

it.each(["legacy History", "Personal Apps"])(
  "rejects a withdrawal during a %s restore build",
  async (kind) => {
    await using root = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "restore-block-"),
    );
    const { engine, pin, css } = await setup(root.path);
    await NodeFSP.writeFile(css, "body { color: blue; }\n");
    const patch = await engine.diff();
    await engine.preview(patch);
    await engine.save();
    const old = (await engine.checkpoints()).checkpoints[0]!;
    const personal = await engine.personalEdition();
    await engine.rollback();
    let revoked: string[] = [];
    const safety = createCommunitySafety(root.path, async () => ({
      status: 200,
      json: { revoked },
    }));
    const upgraded = createSourceEditions(root.path, pin, undefined, safety);
    fixture.beforeBuild.mockImplementationOnce(async () => {
      revoked = [patchSha(personal.patch)];
    });
    await expect(
      kind === "legacy History"
        ? upgraded.restoreCheckpoint(old.id)
        : upgraded.restorePersonal(personal, ""),
    ).rejects.toThrow("blocked");
    expect(await upgraded.diff()).toBe("");
    expect((await upgraded.personalEdition()).patch).toBe("");
  },
);

it("keeps a queued import out of the save that is still building", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "pending-save-"),
  );
  const { pin, cwd } = await setup(root.path);
  const safety = createCommunitySafety(root.path, async () => ({
    status: 200,
    json: { revoked: [] },
  }));
  const app = createSourceEditions(root.path, pin, undefined, safety);
  const a = { sha: patchSha(addition()), title: "First" };
  const bPatch = addition("apps/web/src/Queued.ts");
  const b = { sha: patchSha(bPatch), title: "Second" };
  const first = await app.apply(addition(), true, false, a);
  let queued: Promise<string> | undefined;
  fixture.beforeBuild.mockImplementationOnce(async () => {
    queued = app.apply(bPatch, true, false, b);
    expect(await safety.pending("t3")).toEqual(a);
  });
  await app.applyDraft(cwd, first);
  await queued;
  expect((await app.personalEdition()).origins?.map((row) => row.sha)).toEqual([a.sha]);
  expect(await safety.pending("t3")).toEqual(b);
});
it("drops only the removed linked patch and rejects undo after withdrawal", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "linked-uninstall-"),
  );
  const { pin } = await setup(root.path);
  let revoked: string[] = [];
  const safety = createCommunitySafety(root.path, async () => ({ status: 200, json: { revoked } }));
  const app = createSourceEditions(root.path, pin, undefined, safety);
  const layers = [addition("apps/web/src/Lower.ts"), addition()];
  for (const raw of layers) {
    const patch = await app.apply(raw, true);
    await safety.begin("t3", { sha: patchSha(raw), finalSha: patchSha(patch), title: "Theme" });
    await app.preview(patch);
    await app.save();
  }
  await app.applyReviewed({
    operation: "remove",
    patches: [{ id: "theme", name: "Theme", patch: addition() }],
    signal: new AbortController().signal,
  });
  revoked = [patchSha(addition())];
  expect((await app.personalEdition()).origins?.map((row) => row.sha)).toEqual([
    patchSha(layers[0]!),
  ]);
  await safety.assertAllowed("t3");
  await expect(app.rollback()).rejects.toThrow("blocked");
});

it("repairs an old T3 uninstall with only the separate installed list", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "old-t3-"));
  const { engine, pin } = await setup(root.path);
  const installed = [];
  for (const raw of [addition("apps/web/src/Lower.ts"), addition()]) {
    const patch = await engine.apply(raw, true);
    await engine.preview(patch);
    await engine.save();
    installed.push({
      app: "t3",
      sha: patchSha(raw),
      finalSha: patchSha(patch),
      title: "Theme",
      edition: await engine.phoneVersion(),
    });
  }
  await engine.applyReviewed({
    operation: "remove",
    patches: [{ id: "theme", name: "Theme", patch: addition() }],
    signal: new AbortController().signal,
  });
  await NodeFSP.writeFile(
    NodePath.join(root.path, "community-mods.json"),
    JSON.stringify({ installed, pending: {} }),
  );
  const safety = createCommunitySafety(root.path, async () => ({
    status: 200,
    json: { revoked: [patchSha(addition())] },
  }));
  const failing = createSourceEditions(root.path, pin, undefined, {
    ...safety,
    publish: async () => {
      throw new Error("repair failed");
    },
  });
  await expect(failing.phoneVersion()).resolves.toBeDefined();
  await expect(safety.assertAllowed("t3")).rejects.toThrow("blocked");
  const cold = createSourceEditions(root.path, pin, undefined, safety);
  expect((await cold.personalEdition()).origins?.map((row) => row.sha)).toEqual([
    installed[0]!.sha,
  ]);
  await safety.assertAllowed("t3");
  await expect(cold.rollback()).rejects.toThrow("blocked");
});
it("drops a normalized bottom layer only when its entire change was removed", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "bottom-"));
  const { pin } = await setup(root.path);
  let revoked: string[] = [];
  const safety = createCommunitySafety(root.path, async () => ({ status: 200, json: { revoked } }));
  const app = createSourceEditions(root.path, pin, undefined, safety);
  const patches = [addition(), addition("apps/web/src/Middle.ts"), addition("apps/web/src/Top.ts")];
  for (const raw of patches) {
    const patch = await app.apply(raw, true);
    await safety.begin("t3", { sha: patchSha(raw), finalSha: patchSha(patch), title: "Theme" });
    await app.preview(patch);
    await app.save();
  }
  await app.applyReviewed({
    operation: "remove",
    patches: [{ id: "theme", name: "Theme", patch: addition() }],
    signal: new AbortController().signal,
  });
  revoked = [patchSha(addition())];
  await safety.assertAllowed("t3");
  expect((await app.personalEdition()).origins?.map((row) => row.sha)).toEqual(
    patches.slice(1).map(patchSha),
  );
});
it("preserves the origin of a partially removed linked patch", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "partial-"));
  const { pin, css } = await setup(root.path);
  let revoked: string[] = [];
  const revision = "a".repeat(40);
  const safety = createCommunitySafety(root.path, async () => ({ status: 200, json: { revoked } }));
  const app = createSourceEditions(root.path, pin, undefined, safety);
  await app.apply(addition(), true);
  await NodeFSP.writeFile(css, "body { color: teal; }\n");
  const patch = await app.diff();
  await safety.begin("t3", {
    sha: patchSha(addition()),
    finalSha: patchSha(patch),
    revision,
    title: "Theme",
  });
  await app.preview(patch);
  await app.save();
  await app.applyReviewed({
    operation: "remove",
    patches: [{ id: "theme", name: "Theme", patch: addition() }],
    signal: new AbortController().signal,
  });
  expect((await app.personalEdition()).patch).toContain("teal");
  revoked = [revision];
  await expect(safety.assertAllowed("t3")).rejects.toThrow("blocked");
});

it.each([
  "upgrade",
  "Save version",
  "Before restoring",
  "pruned history",
  "after Personal Apps restore",
])("restores %s without a mod ledger", async (kind) => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "old-local-"));
  const { engine, pin, cwd, update } = await setup(root.path);
  await NodeFSP.writeFile(
    NodePath.join(cwd, "apps/web/src/Example.ts"),
    "export const local = true;\n",
  );
  let app = engine;
  let base = pin;
  if (kind === "Save version") {
    await engine.saveCheckpoint();
  } else if (kind === "Before restoring") {
    await engine.restoreCheckpoint("original");
  } else {
    await engine.preview(await engine.diff());
    await engine.save();
    if (kind === "upgrade") {
      base = await update("body { margin: 0; }\n");
      app = createSourceEditions(root.path, base);
      expect(await app.upgrade()).toBe("updated");
    } else if (kind === "pruned history") {
      const history = createModHistory(NodePath.join(root.path, "history"), {
        app: "t3",
        version: "1",
      });
      for (let i = 0; i < 41; i++)
        await history.record({
          kind: "edit",
          base,
          patch: addition("apps/web/src/Later" + i + ".ts"),
        });
      expect(await history.list()).toHaveLength(40);
    } else {
      const source = await engine.personalEdition();
      await engine.rollback();
      await engine.restorePersonal(source, "");
      const [account] = (await engine.checkpoints()).checkpoints;
      await engine.restoreCheckpoint("original");
      await engine.restoreCheckpoint(account!.id);
      await NodeFSP.rm(NodePath.join(root.path, "history"), { force: true, recursive: true });
    }
  }
  const entries = (await app.checkpoints()).checkpoints;
  const entry =
    kind === "Before restoring"
      ? entries.find((row) => row.title === "Before restoring Original")
      : entries[0];
  if (kind !== "Before restoring") await app.restoreCheckpoint("original");
  await expect(NodeFSP.stat(NodePath.join(root.path, "community-mods.json"))).rejects.toMatchObject(
    { code: "ENOENT" },
  );
  const safety = createCommunitySafety(root.path, async () => ({
    status: 200,
    json: { revoked: [] },
  }));
  const updated = createSourceEditions(root.path, base, undefined, safety);
  await updated.restoreCheckpoint(entry!.id);
  expect((await updated.personalEdition()).patch).toContain("export const local");
});

it("restores the older local edit after a different Personal Apps version", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "local-after-account-"),
  );
  const { engine, pin, css } = await setup(root.path);
  await NodeFSP.writeFile(css, "body { color: teal; }\n");
  await engine.preview(await engine.diff());
  await engine.save();
  const [local] = (await engine.checkpoints()).checkpoints;
  await engine.restoreCheckpoint("original");
  await NodeFSP.writeFile(css, "body { color: red; }\n");
  await engine.preview(await engine.diff());
  await engine.save();
  const account = await engine.personalEdition();
  await engine.restoreCheckpoint("original");
  await engine.restorePersonal(account, "");
  await engine.restoreCheckpoint(local!.id);
  const [restored] = (await engine.checkpoints()).checkpoints;
  await engine.restoreCheckpoint("original");
  const safety = createCommunitySafety(root.path, async () => ({
    status: 200,
    json: { revoked: [] },
  }));
  const updated = createSourceEditions(root.path, pin, undefined, safety);
  await updated.restoreCheckpoint(restored!.id);
  expect(await NodeFSP.readFile(css, "utf8")).toContain("teal");
});

it("checks each layer of a legacy account restore matching an older untracked local tree", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "same-account-"),
  );
  const { engine, pin } = await setup(root.path);
  let first = "";
  for (const file of ["Footer", "Help"]) {
    const patch = await engine.apply(addition("apps/web/src/" + file + ".ts"), true);
    first ||= patchSha(patch);
    await engine.preview(patch);
    await engine.save();
  }
  const account = await engine.personalEdition();
  await engine.restoreCheckpoint("original");
  await engine.restorePersonal(account, "");
  const [target] = (await engine.checkpoints()).checkpoints;
  await engine.restoreCheckpoint("original");
  const safety = createCommunitySafety(root.path, async () => ({
    status: 200,
    json: { revoked: [first] },
  }));
  const updated = createSourceEditions(root.path, pin, undefined, safety);
  await expect(updated.restoreCheckpoint(target!.id)).rejects.toThrow(/verified|blocked/);
  expect((await updated.personalEdition()).patch).toBe("");
});
it.each(["legacy account", "pruned linked"])(
  "refuses a %s stack with missing per-mod history",
  async (kind) => {
    await using root = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "legacy-stack-"),
    );
    const { engine, pin } = await setup(root.path);
    for (const file of ["Footer", "Help"]) {
      const patch = await engine.apply(addition("apps/web/src/" + file + ".ts"), true);
      await engine.preview(patch);
      await engine.save();
    }
    let [target] = (await engine.checkpoints()).checkpoints;
    if (kind === "legacy account") {
      const account = await engine.personalEdition();
      // A second machine knows only the combined patch.
      const other = createSourceEditions(NodePath.join(root.path, "recipient"), pin);
      await other.ensureTools(async () => true);
      await other.prepare();
      await other.restorePersonal(account, "");
      [target] = (await other.checkpoints()).checkpoints;
      await other.restoreCheckpoint("original");
    } else {
      await engine.applyReviewed({
        operation: "remove",
        patches: [{ id: "help", name: "Help", patch: addition("apps/web/src/Help.ts") }],
        signal: new AbortController().signal,
      });
      await engine.restoreCheckpoint("original");
    }
    const dir = kind === "legacy account" ? NodePath.join(root.path, "recipient") : root.path;
    await NodeFSP.rm(NodePath.join(dir, "history"), { recursive: true, force: true });
    const safety = createCommunitySafety(dir, async () => ({
      status: 200,
      json: { revoked: [patchSha(addition("apps/web/src/Footer.ts"))] },
    }));
    const updated = createSourceEditions(dir, pin, undefined, safety);
    await expect(updated.restoreCheckpoint(target!.id)).rejects.toThrow(/verified|blocked/);
    expect((await updated.personalEdition()).patch).toBe("");
  },
);

it.each(["Store", "Personal Apps", "unverified"])(
  "checks pre-tracking %s layers against their actual base",
  async (kind) => {
    await using root = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "old-layer-"),
    );
    const { engine, pin, css } = await setup(root.path);
    if (kind === "Store") {
      await engine.applyReviewed({
        operation: "install",
        patches: [{ id: "inbox", name: "Inbox", patch: addition() }],
        signal: new AbortController().signal,
      });
    } else {
      await NodeFSP.writeFile(css, "body { color: teal; }\n");
      await engine.preview(await engine.diff());
      await engine.save();
      if (kind === "Personal Apps") {
        const source = await engine.personalEdition();
        await engine.rollback();
        await engine.restorePersonal(source, "");
      }
    }
    const [entry] = (await engine.checkpoints()).checkpoints;
    await engine.rollback();
    if (kind === "unverified")
      await NodeFSP.rm(NodePath.join(root.path, "history"), { force: true, recursive: true });
    const safety = createCommunitySafety(root.path, async () => ({
      status: 200,
      json: { revoked: [] },
    }));
    if (kind === "unverified") {
      await safety.begin("t3", { sha: patchSha("older mod"), title: "Theme" });
      await safety.removed("t3");
    }
    const updated = createSourceEditions(root.path, pin, undefined, safety);
    if (kind === "unverified")
      await expect(updated.restoreCheckpoint(entry!.id)).rejects.toThrow("verified");
    else {
      await updated.restoreCheckpoint(entry!.id);
      expect((await updated.personalEdition()).patch).not.toBe("");
    }
  },
);
it.each(["Undo", "Undo with stale installed record", "fallback"])(
  "refuses a withdrawn legacy layer on %s from a clean edition",
  async (kind) => {
    await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "old-undo-"));
    const { engine, pin, cwd } = await setup(root.path);
    const patch = await engine.apply(addition(), true);
    await engine.preview(patch);
    const dir = await engine.save();
    const row = {
      app: "t3",
      edition: await engine.phoneVersion(),
      sha: patchSha(addition()),
      finalSha: patchSha(patch),
      title: "Theme",
    };
    await engine.restoreCheckpoint("original");
    await NodeFSP.writeFile(
      NodePath.join(root.path, "community-mods.json"),
      JSON.stringify(
        kind === "Undo with stale installed record"
          ? { installed: [row], pending: {} }
          : { legacy: [row], installed: [], pending: {} },
      ),
    );
    const safety = createCommunitySafety(root.path, async () => ({
      status: 200,
      json: { revoked: [row.sha] },
    }));
    const updated = createSourceEditions(root.path, pin, undefined, safety);
    const before = await updated.phoneVersion();
    if (kind !== "fallback") await expect(updated.rollback()).rejects.toThrow("blocked");
    else {
      const clean = await updated.current();
      expect(clean).not.toBe(dir);
      await NodeFSP.writeFile(NodePath.join(clean!, "index.html"), "damaged");
      const offline = createSourceEditions(
        root.path,
        pin,
        undefined,
        createCommunitySafety(root.path, async () => {
          throw new Error("offline");
        }),
      );
      await expect(offline.current()).resolves.toBeUndefined();
      await expect(updated.current()).rejects.toThrow("blocked");
    }
    expect(await updated.phoneVersion()).toBe(before);
    await expect(NodeFSP.stat(NodePath.join(cwd, file))).rejects.toMatchObject({ code: "ENOENT" });
  },
);

it.each(["original", "remove", "pruned", "missing records"])(
  "checks each layer in pre-tracking History after %s, including after restart",
  async (action) => {
    await using root = await NodeFSP.mkdtempDisposable(
      NodePath.join(NodeOS.tmpdir(), "old-stack-"),
    );
    const { engine, pin, css } = await setup(root.path);
    await NodeFSP.writeFile(css, "body { color: teal; }\n");
    await engine.preview(await engine.diff());
    await engine.save();
    const install = async (name: string) => {
      const raw = addition("apps/web/src/" + name + ".ts");
      const patch = await engine.apply(raw, true);
      await engine.preview(patch);
      await engine.save();
      return {
        app: "t3",
        edition: await engine.phoneVersion(),
        title: name,
        sha: patchSha(raw),
        finalSha: patchSha(patch),
      };
    };
    const footer = await install("Footer");
    const help = await install("Help");
    expect(help.finalSha).not.toBe(patchSha((await engine.personalEdition()).patch));
    const [both, first, mine] = (await engine.checkpoints()).checkpoints;
    const file = NodePath.join(root.path, "community-mods.json");
    let revoked: string[] = [];
    const restart = () => {
      const safety = createCommunitySafety(root.path, async () => ({
        status: 200,
        json: { revoked },
      }));
      return { safety, app: createSourceEditions(root.path, pin, undefined, safety) };
    };
    if (action === "missing records") {
      await engine.restoreCheckpoint("original");
    } else {
      await NodeFSP.writeFile(file, JSON.stringify({ installed: [footer, help], pending: {} }));
      const { app } = restart();
      if (action === "pruned") {
        await app.restoreCheckpoint("original");
        await NodeFSP.rm(NodePath.join(root.path, "history"), { force: true, recursive: true });
      } else if (action === "original") await app.restoreCheckpoint("original");
      else {
        await app.rollback();
        await app.rollback();
      }
    }
    const { app, safety } = restart();
    const before = await app.personalEdition();
    revoked = [help.sha];
    const refusal = action === "missing records" ? "verified" : "blocked";
    await expect(app.restoreCheckpoint(both!.id)).rejects.toThrow(refusal);
    revoked = [footer.sha];
    await expect(app.restoreCheckpoint(first!.id)).rejects.toThrow(refusal);
    await expect(app.restoreCheckpoint(both!.id)).rejects.toThrow(refusal);
    expect(await app.personalEdition()).toEqual(before);
    await app.restoreCheckpoint(mine!.id);
    expect(await NodeFSP.readFile(css, "utf8")).toContain("teal");
    if (action !== "missing records") {
      revoked = [help.sha];
      await app.restoreCheckpoint(first!.id);
      await safety.assertAllowed("t3");
      revoked = [footer.sha];
      await expect(safety.assertAllowed("t3")).rejects.toThrow("blocked");
    }
  },
);

it("checks the patch of a legacy History entry without a source list", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "legacy-history-"),
  );
  // A launcher without community tracking writes the pre-upgrade History format.
  const { engine, pin, localGit } = await setup(root.path);
  const patch = await engine.apply(addition(), true);
  await engine.preview(patch);
  await engine.save();
  const old = (await engine.checkpoints()).checkpoints[0]!;
  expect(localGit("log", "-1", "--format=%B", old.id)).not.toContain("Community-Mods:");
  const digest = patchSha((await engine.personalEdition()).patch);
  await engine.rollback();
  const safety = createCommunitySafety(root.path, async () => ({
    status: 200,
    json: { revoked: [digest] },
  }));
  const upgraded = createSourceEditions(root.path, pin, undefined, safety);
  const draft = await upgraded.apply(addition(), true);
  const before = await upgraded.checkpoints();
  await expect(upgraded.restoreCheckpoint(old.id)).rejects.toThrow("blocked");
  expect(await upgraded.checkpoints()).toEqual(before);
  expect(await upgraded.diff()).toBe(draft);
});

it("binds unkept and edited checkpoints to their actual commit, even with identical patches", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "draft-history-"),
  );
  const { pin, css } = await setup(root.path);
  const first = "a".repeat(40);
  const second = "b".repeat(40);
  let revoked: string[] = [];
  const safety = createCommunitySafety(root.path, async () => ({ status: 200, json: { revoked } }));
  const engine = createSourceEditions(root.path, pin, undefined, safety);
  const stage = async (revision: string) => {
    const patch = await engine.apply(addition(), true);
    await safety.begin("t3", { title: "Theme\u2028mod", sha: patchSha(patch), revision });
    return patch;
  };
  await stage(first);
  await engine.saveCheckpoint();
  const draft = (await engine.checkpoints()).checkpoints[0]!.id;
  await engine.restoreCheckpoint("original");
  await safety.discard("t3");
  const patch = await stage(second);
  await engine.preview(patch);
  await engine.save();
  await safety.keep("t3", await engine.phoneVersion());
  const kept = (await engine.checkpoints()).checkpoints[0]!.id;
  expect(kept).not.toBe(draft);
  await NodeFSP.writeFile(css, "body { color: red; }\n");
  await engine.restoreCheckpoint("original");
  const edited = (await engine.checkpoints()).checkpoints.find(
    (row) => row.title === "Before restoring Original",
  )!;
  revoked = [second];
  await expect(engine.restoreCheckpoint(kept)).rejects.toThrow("blocked");
  await expect(engine.restoreCheckpoint(edited.id)).rejects.toThrow("blocked");
  await engine.restoreCheckpoint(draft);
  await safety.assertAllowed("t3");
  revoked = [first];
  await expect(engine.restoreCheckpoint(draft)).rejects.toThrow("blocked");
  // Identical files still need the newly selected commit.
  await safety.begin("t3", { title: "Unrelated", sha: "c".repeat(64) });
  await engine.restoreCheckpoint(kept);
  expect(await safety.pending("t3")).toBeUndefined();
  expect((await engine.checkpoints()).checkpoints.find((entry) => entry.current)?.id).toBe(kept);
  await safety.assertAllowed("t3");
  revoked = [second];
  await expect(safety.assertAllowed("t3")).rejects.toThrow("blocked");
});

it("checks withdrawn commits before History and Personal Apps restore even after rollback", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "restore-mod-"),
  );
  const { pin, cwd } = await setup(root.path);
  const revision = "d".repeat(40);
  let revoked: string[] = [];
  const safety = createCommunitySafety(root.path, async () => ({ status: 200, json: { revoked } }));
  const reopen = () => createSourceEditions(root.path, pin, undefined, safety);
  const engine = reopen();
  const patch = await engine.apply(addition(), true);
  await safety.begin("t3", { sha: patchSha(patch), title: "First", revision });
  await engine.preview(patch);
  await engine.save();
  await safety.keep("t3", await engine.phoneVersion());
  const saved = await engine.personalEdition();
  const first = (await engine.checkpoints()).checkpoints[0]!;
  await engine.rollback();
  await safety.removed("t3");
  revoked = [revision];
  const restored = reopen();
  await expect(restored.restoreCheckpoint(first.id)).rejects.toThrow("blocked");
  await expect(restored.restorePersonal(saved, "")).rejects.toThrow("blocked");
  await expect(NodeFSP.stat(NodePath.join(cwd, file))).rejects.toMatchObject({ code: "ENOENT" });
  revoked = [];
  await restored.restorePersonal(saved, "");
  revoked = [revision];
  await expect(safety.assertAllowed("t3")).rejects.toThrow("blocked");
  await expect(restored.restoreCheckpoint(first.id)).rejects.toThrow("blocked");
  await restored.restoreCheckpoint("original");
  await expect(safety.assertAllowed("t3")).resolves.toBeUndefined();
  await expect(restored.rollback()).rejects.toThrow("blocked");
  await expect(safety.assertAllowed("t3")).resolves.toBeUndefined();
  expect(await restored.diff()).toBe("");
});

it("records each kept version and restores forward, saving unsaved edits first", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-history-"));
  const { engine, cwd, css } = await setup(root.path);
  const added = await engine.apply(addition(), true);
  await engine.preview(added);
  await engine.save();
  await NodeFSP.writeFile(css, "body { color: red; }\n");
  await engine.preview(await engine.diff());
  await engine.save();
  const titles = async () => (await engine.checkpoints()).checkpoints.map((entry) => entry.title);
  expect(await titles()).toEqual(["Edited index.css", "Edited Example.ts", "Original"]);
  const [latest, first] = (await engine.checkpoints()).checkpoints;
  expect(latest?.current).toBe(true);

  await NodeFSP.writeFile(css, "body { color: blue; }\n");
  expect((await engine.checkpoints()).dirty).toBe(true);
  await engine.restoreCheckpoint(first!.id);
  expect(await NodeFSP.readFile(css, "utf8")).toBe("body {}\n");
  expect(await NodeFSP.readFile(NodePath.join(cwd, file), "utf8")).toContain("First");
  expect(await engine.diff()).toBe("");
  const after = await engine.checkpoints();
  expect(after.dirty).toBe(false);
  expect(after.checkpoints.map((entry) => entry.title)).toEqual([
    "Restored: Edited Example.ts",
    "Before restoring Edited Example.ts",
    "Edited index.css",
    "Edited Example.ts",
    "Original",
  ]);
  expect(after.checkpoints[0]?.current).toBe(true);
  expect(after.checkpoints[0]?.restoredFrom).toBe(first!.id);

  // The edits a restore replaced are one restore away.
  await engine.restoreCheckpoint(after.checkpoints[1]!.id);
  expect(await NodeFSP.readFile(css, "utf8")).toBe("body { color: blue; }\n");
  await engine.restoreCheckpoint("original");
  expect(await NodeFSP.readFile(css, "utf8")).toBe("body {}\n");
  await expect(NodeFSP.stat(NodePath.join(cwd, file))).rejects.toMatchObject({ code: "ENOENT" });
  expect((await engine.checkpoints()).checkpoints[0]).toMatchObject({
    title: "Restored: Original",
    current: true,
  });
  await expect(engine.restoreCheckpoint("f".repeat(40))).rejects.toThrow("no longer available");

  await NodeFSP.writeFile(css, "body { margin: 0; }\n");
  await engine.saveCheckpoint();
  expect((await titles())[0]).toBe("Edited index.css");
  expect(await NodeFSP.readFile(css, "utf8")).toBe("body { margin: 0; }\n");
});

it("carries history through an update and replays older versions onto the new base", async () => {
  await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "t3-replay-"));
  const initial = "body {}\nmain {}\nfooter {}\n";
  const { engine, cwd, css, update } = await setup(root.path, initial);
  const added = await engine.apply(addition(), true);
  await engine.preview(added);
  await engine.save();
  await NodeFSP.writeFile(css, initial.replace("body {}", "body { color: red; }"));
  await engine.preview(await engine.diff());
  await engine.save();
  const [colored, withFile] = (await engine.checkpoints()).checkpoints;
  await engine.restoreCheckpoint("original");

  const upstream = initial.replace("body {}", "body { color: blue; }");
  const pin = await update(upstream);
  const next = createSourceEditions(root.path, pin);
  expect(await next.upgrade()).toBe("updated");
  const workspace = await next.prepare();
  expect(workspace).not.toBe(cwd);
  const titles = (await next.checkpoints()).checkpoints.map((entry) => entry.title);
  expect(titles).toEqual([
    expect.stringMatching(/^Updated to T3 /),
    "Restored: Original",
    "Edited index.css",
    "Edited Example.ts",
    "Original",
  ]);

  // The red body conflicts with the updated line and changes nothing.
  await expect(next.restoreCheckpoint(colored!.id)).rejects.toMatchObject({
    _tag: "CheckpointConflictError",
  });
  expect(await next.diff()).toBe("");
  // The added file lands on the new base and keeps the update.
  await next.restoreCheckpoint(withFile!.id);
  const nextCss = NodePath.join(workspace, "apps/web/src/index.css");
  expect(await NodeFSP.readFile(nextCss, "utf8")).toBe(upstream);
  expect(await NodeFSP.readFile(NodePath.join(workspace, file), "utf8")).toContain("First");
  expect((await next.checkpoints()).checkpoints[0]).toMatchObject({
    title: "Restored: Edited Example.ts",
    current: true,
  });
  void css;
});

it("restores only kept personal changes into a second checkout and can undo them", async () => {
  await using root = await NodeFSP.mkdtempDisposable(
    NodePath.join(NodeOS.tmpdir(), "t3-personal-"),
  );
  const { engine, pin, css } = await setup(root.path);
  await engine.apply(addition());
  await engine.preview();
  await engine.save();
  await NodeFSP.writeFile(css, "body { color: red; }\n");
  await engine.preview();
  await engine.save();
  await NodeFSP.appendFile(css, "/* unsaved */\n");
  const saved = await engine.personalEdition();
  expect(saved.patch).toContain("Example.ts");
  expect(saved.patch).toContain("color: red");
  expect(saved.patch).not.toContain("unsaved");

  const second = NodePath.join(root.path, "second");
  const recipient = createSourceEditions(second, pin);
  const stock = await recipient.personalEdition();
  expect(stock).toEqual({ base: pin, patch: "" });
  await expect(recipient.restorePersonal(saved, "")).rejects.toThrow("Prepare");
  await recipient.ensureTools(async () => true);
  const workspace = await recipient.prepare();
  await expect(recipient.restorePersonal({ ...saved, base: "a".repeat(40) }, "")).rejects.toThrow(
    "update",
  );
  await expect(
    recipient.restorePersonal({ ...saved, patch: addition("apps/web/vite.config.ts") }, ""),
  ).rejects.toThrow("invalid");
  const current = await recipient.restorePersonal(saved, "");
  expect(await NodeFSP.readFile(NodePath.join(current!, "index.html"), "utf8")).toContain(
    "color: red",
  );
  const cold = createSourceEditions(second, pin);
  expect(await cold.personalEdition()).toEqual(saved);
  expect(await cold.shareDiff()).toBe("");
  const history = await cold.checkpoints();
  expect(history.savedDigest).toBeUndefined();
  expect(history.checkpoints[0]?.current).toBe(true);
  await expect(cold.restorePersonal(stock, "")).rejects.toThrow("changed");

  const live = NodePath.join(workspace, "apps/web/src/index.css");
  await NodeFSP.appendFile(live, "/* local */\n");
  await expect(cold.restorePersonal(stock, saved.patch)).rejects.toThrow("draft");
  expect(await cold.diff()).toContain("local");
  await cold.discard();
  NodeChildProcess.execFileSync("git", ["add", file], { cwd: workspace });
  await expect(cold.restorePersonal(stock, saved.patch)).rejects.toThrow("staged");
  NodeChildProcess.execFileSync("git", ["restore", "--staged", file], { cwd: workspace });
  fixture.beforeBuild.mockRejectedValueOnce(new Error("compiler failed"));
  await expect(cold.restorePersonal(stock, saved.patch)).rejects.toThrow("compiler failed");
  expect(await cold.current()).toBe(current);
  expect(await cold.diff()).toBe("");
  await cold.restorePersonal(stock, saved.patch);
  expect(await cold.personalEdition()).toEqual(stock);
  expect(await cold.rollback()).toBe(current);
  expect(await cold.personalEdition()).toEqual(saved);
});

it.each(["current", "older install"])(
  "keeps Simple Sidebar manageable after saving two lines beside its import (%s)",
  async (origin) => {
    await using root = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "sidebar-"));
    const { patch, name } = simpleSidebar;
    const files = Object.fromEntries(
      Array.from(preimages([patch]), ([path, lines]) => [
        path,
        Array.from(lines, (line, i) => line ?? "gap " + i).join("\n") + "\n",
      ]),
    );
    const { engine, cwd, pin, localGit } = await setup(root.path, undefined, files);
    const item = { id: "t3:" + NodeCrypto.hash("sha256", pin + patch), name, patch };
    const change = {
      operation: "install" as const,
      patches: [item],
      signal: new AbortController().signal,
    };
    await engine.applyReviewed(change);
    if (origin === "older install") {
      const stateFile = NodePath.join(root.path, "editions.json");
      const state = JSON.parse(await NodeFSP.readFile(stateFile, "utf8"));
      delete state.saved.order;
      await NodeFSP.writeFile(stateFile, JSON.stringify(state));
      const patch = addition();
      await engine.applyReviewed({
        ...change,
        patches: [{ id: "t3:" + NodeCrypto.hash("sha256", pin + patch), name: "Example", patch }],
      });
    }
    const file = NodePath.join(cwd, "apps/web/src/components/Sidebar.tsx");
    const lines = (await NodeFSP.readFile(file, "utf8")).split("\n");
    const at = lines.findIndex(
      (line) => line.startsWith("import") && line.includes("adjacentGroupMembers"),
    );
    expect(at).toBeGreaterThan(0);
    const mine = [
      'const MY_SIDEBAR_LABEL = "mine";',
      'function mySidebarLabel(name: string) { return name ? MY_SIDEBAR_LABEL + ":" + name : MY_SIDEBAR_LABEL; }',
    ];
    lines.splice(at + 1, 0, ...mine);
    await NodeFSP.writeFile(file, lines.join("\n"));
    await engine.preview(await engine.diff());
    await engine.save();
    const cold = createSourceEditions(root.path, pin);
    expect(await cold.installedPatches([patch])).toEqual([patch]);
    const saved = await cold.current();
    await expect(cold.applyReviewed(change)).rejects.toMatchObject({
      failure: { kind: "stale-revision" },
    });
    expect(await cold.current()).toBe(saved);
    await expect(cold.applyReviewed({ ...change, operation: "remove" })).rejects.toMatchObject({
      unclearPlace: true,
    });
    expect(await cold.current()).toBe(saved);
    expect(await cold.diff()).toBe("");
    expect(await NodeFSP.readFile(file, "utf8")).toBe(lines.join("\n"));

    // Manually return the source to stock, keeping only the two personal lines.
    localGit("restore", "--source=" + pin, "--worktree", "--", "apps/web/src");
    for (const path of ["simpleSidebarOrder.ts", "simpleSidebarOrder.test.ts"])
      await NodeFSP.rm(NodePath.join(NodePath.dirname(file), path), { force: true });
    await NodeFSP.appendFile(
      file,
      [...mine, "import {", "  mine,", '} from "./mine";', ""].join("\n"),
    );
    await cold.preview(await cold.diff());
    await cold.save();
    expect(await cold.installedPatches([patch])).toEqual([]);
  },
);
