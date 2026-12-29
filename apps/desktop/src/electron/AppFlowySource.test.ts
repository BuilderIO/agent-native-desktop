// oxlint-disable effecttsgo/node-builtin-import -- Unit tests run real Git on temp repositories with fake build tools.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  APPFLOWY_SOURCE,
  createAppFlowySource,
  isEditableAppFlowyPath,
  readReviewedPatches,
  type AppFlowySourceExec,
} from "./AppFlowySource.ts";
import { APPFLOWY_EDITION_BUNDLE_ID } from "./AppFlowyApp.ts";
import { checkNativeDiscard, checkNativeRollback } from "./NativeRollback.testHelpers.ts";

const execFile = NodeUtil.promisify(NodeChildProcess.execFile);
const cleanupDirs: string[] = [];
const LIB = "frontend/appflowy_flutter/lib";

async function temp() {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "appflowy-source-test-"));
  cleanupDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (cleanupDirs.length) {
    await NodeFSP.rm(cleanupDirs.pop()!, { recursive: true, force: true }).catch(() => {});
  }
});

const gitIn = (cwd: string, ...args: string[]) =>
  execFile("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd });

async function fakeTools(dir: string, flutterVersion: string = APPFLOWY_SOURCE.flutterVersion) {
  await NodeFSP.mkdir(dir, { recursive: true });
  const script = (name: string, body: string) =>
    NodeFSP.writeFile(NodePath.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  await script("flutter", `echo "Flutter ${flutterVersion} • channel stable"`);
  for (const name of ["cargo", "cargo-make", "duck", "pod", "xcodebuild"]) await script(name, "");
  await script(
    "dart",
    '/bin/mkdir -p "$PUB_CACHE/bin" && echo "$@" >> "$PUB_CACHE/dart.log" && : > "$PUB_CACHE/bin/protoc-gen-dart"',
  );
}

/** A local repository standing in for upstream, with the reviewed patch for it. */
async function upstream() {
  const root = await temp();
  const repo = NodePath.join(root, "upstream");
  await NodeFSP.mkdir(NodePath.join(repo, LIB), { recursive: true });
  await gitIn(repo, "init", "-q");
  await NodeFSP.writeFile(NodePath.join(repo, LIB, "home.dart"), "const home = 'stock';\n");
  // Upstream ignores build output and generated Dart, so a build never shows up as an edit.
  await NodeFSP.writeFile(
    NodePath.join(repo, "frontend", "appflowy_flutter", ".gitignore"),
    "/build/\n*.g.dart\n",
  );
  await gitIn(repo, "add", "-A");
  await gitIn(repo, "commit", "-q", "-m", "upstream");
  const commit = (await gitIn(repo, "rev-parse", "HEAD")).stdout.trim();
  const patches = NodePath.join(root, "patches");
  await NodeFSP.mkdir(patches);
  const patch = [
    `diff --git a/${LIB}/bridge.dart b/${LIB}/bridge.dart`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${LIB}/bridge.dart`,
    "@@ -0,0 +1 @@",
    "+const bridge = 'reviewed';",
    "",
  ].join("\n");
  await NodeFSP.writeFile(NodePath.join(patches, "001-bridge.patch"), patch);
  const digest = NodeCrypto.createHash("sha256").update(patch).update("\n").digest("hex");
  return { repo, commit, patches, digest };
}

async function fixture(onVerify?: () => void, prepareTools?: () => Promise<void>) {
  const up = await upstream();
  const base = NodePath.join(await temp(), "source");
  const tools = NodePath.join(base, "..", "tools");
  await fakeTools(tools);
  const xcode = NodePath.join(base, "..", "xcode-developer");
  await NodeFSP.mkdir(xcode, { recursive: true });
  const builds: string[] = [];
  const buildEnvs: NodeJS.ProcessEnv[] = [];
  const signed: string[] = [];
  const exec: AppFlowySourceExec = {
    run: async (file, args, options) => {
      if (NodePath.basename(file) === "cargo") {
        builds.push(args.join(" "));
        buildEnvs.push(options.env);
        const app = NodePath.join(options.cwd, "..", APPFLOWY_SOURCE.productApp);
        await NodeFSP.mkdir(NodePath.join(app, "Contents", "MacOS"), { recursive: true });
        await NodeFSP.writeFile(
          NodePath.join(app, "Contents", "MacOS", "AppFlowy"),
          `build ${builds.length}`,
          { mode: 0o755 },
        );
        await NodeFSP.writeFile(
          NodePath.join(app, "Contents", "Info.plist"),
          `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.appflowy.appflowy.flutter</string><key>CFBundleName</key><string>AppFlowy</string><key>CFBundleShortVersionString</key><string>0.11.4</string><key>CFBundleVersion</key><string>0.11.4</string></dict></plist>`,
        );
        return { stdout: "", stderr: "" };
      }
      // macOS-only tools are simulated so the suite also runs on Linux CI.
      if (file === "/usr/bin/xcodebuild") return { stdout: "", stderr: "" };
      if (file === "/usr/bin/ditto") {
        await NodeFSP.cp(args[0]!, args[1]!, { recursive: true });
        return { stdout: "", stderr: "" };
      }
      if (file === "/usr/libexec/PlistBuddy") {
        const [, key, ...value] = /^Set :(\S+) (.*)$/.exec(args[1]!) ?? [];
        const plist = args[2]!;
        const text = await NodeFSP.readFile(plist, "utf8");
        const pattern = new RegExp(`(<key>${key}</key><string>)[^<]*(</string>)`);
        await NodeFSP.writeFile(plist, text.replace(pattern, `$1${value.join(" ")}$2`));
        return { stdout: "", stderr: "" };
      }
      if (file === "/usr/bin/security") return { stdout: "", stderr: "" };
      if (file === "/usr/bin/codesign") {
        if (args.includes("--sign"))
          expect(args.slice(0, 6)).toEqual([
            "--force",
            "--deep",
            "--sign",
            "-",
            "--identifier",
            APPFLOWY_EDITION_BUNDLE_ID,
          ]);
        if (args.includes("--verify")) onVerify?.();
        signed.push(args.at(-1)!);
        return { stdout: "", stderr: "" };
      }
      return execFile(file, [...args], {
        cwd: options.cwd,
        env: { ...process.env, ...options.env },
      });
    },
  };
  const source = createAppFlowySource({
    root: base,
    env: { ...process.env, PATH: "" },
    findGit: async () => ({ program: "git", env: process.env }),
    installGit: async () => {},
    gitDownload: { title: "Git", bytes: 1 },
    patchesDir: () => up.patches,
    upstream: { url: up.repo, commit: up.commit },
    reviewedPatchesSha256: up.digest,
    ...(prepareTools ? { prepareTools } : {}),
    toolDirs: [tools],
    xcodeDeveloperDirs: [xcode],
    exec,
  });
  const repo = NodePath.join(base, "src");
  return { base, repo, source, builds, buildEnvs, signed, up, tools, xcode, exec };
}

async function prepared() {
  const f = await fixture();
  expect(await f.source.prepare(async () => true)).toEqual({});
  return f;
}

async function editAndReview(
  repo: string,
  source: Awaited<ReturnType<typeof fixture>>["source"],
  text: string,
) {
  await NodeFSP.writeFile(NodePath.join(repo, LIB, "home.dart"), text);
  return source.diff();
}

describe("AppFlowySource pin", () => {
  it("pins the upstream commit and the reviewed patch set bundled with the app", async () => {
    expect(APPFLOWY_SOURCE.commit).toMatch(/^[a-f0-9]{40}$/);
    expect(APPFLOWY_SOURCE.url).toBe("https://github.com/AppFlowy-IO/AppFlowy.git");
    const dir = NodePath.resolve(
      import.meta.dirname,
      "../../../../agent-native/upstream/mods/appflowy",
    );
    const patches = await readReviewedPatches(dir);
    expect(patches.map((patch) => patch.name)).toEqual([
      "001-agent-bridge.patch",
      "002-macos-deployment-target.patch",
    ]);
    await expect(readReviewedPatches(dir, "0".repeat(64))).rejects.toThrow(/reviewed version/);
  });

  it("ships the license and corresponding-source notes beside the patch", async () => {
    const dir = NodePath.resolve(
      import.meta.dirname,
      "../../../../agent-native/upstream/mods/appflowy",
    );
    expect(await NodeFSP.readFile(NodePath.join(dir, "LICENSE"), "utf8")).toContain(
      "GNU AFFERO GENERAL PUBLIC LICENSE",
    );
    const notes = await NodeFSP.readFile(NodePath.join(dir, "SOURCE.md"), "utf8");
    expect(notes).toContain(APPFLOWY_SOURCE.commit);
    expect(notes).toContain("is not made,\nendorsed or supported");
  });

  it("only lets edits touch hand-written Dart under the app's lib folder", () => {
    expect(isEditableAppFlowyPath(`${LIB}/plugins/document/editor_page.dart`)).toBe(true);
    expect(isEditableAppFlowyPath(`${LIB}/agent_native/new_file.dart`)).toBe(true);
    expect(isEditableAppFlowyPath(`${LIB}/generated/locale_keys.g.dart`)).toBe(false);
    expect(isEditableAppFlowyPath(`${LIB}/user/user_bloc.freezed.dart`)).toBe(false);
    expect(isEditableAppFlowyPath("frontend/appflowy_flutter/pubspec.yaml")).toBe(false);
    expect(isEditableAppFlowyPath("frontend/rust-lib/flowy-core/src/lib.rs")).toBe(false);
    expect(isEditableAppFlowyPath("frontend/appflowy_flutter/macos/Runner/AppDelegate.swift")).toBe(
      false,
    );
    expect(isEditableAppFlowyPath(`${LIB}/../../pubspec.dart`)).toBe(false);
  });
});

describe("AppFlowySource setup", () => {
  it("asks before fetching and stops when the user declines", async () => {
    const { source } = await fixture();
    let asked = 0;
    const result = await source.prepare(async (plan) => {
      asked += 1;
      expect(plan.checkout).toBe(true);
      expect(plan.tools).toEqual([]);
      return false;
    });
    expect(asked).toBe(1);
    expect(result.setupIssue).toMatch(/cancelled/);
    expect((await source.status()).prepared).toBe(false);
  });

  it("checks out the pinned commit, applies the reviewed mod and does not ask again", async () => {
    const { source, repo, up } = await prepared();
    expect(await NodeFSP.readFile(NodePath.join(repo, LIB, "bridge.dart"), "utf8")).toContain(
      "reviewed",
    );
    expect((await gitIn(repo, "rev-parse", "agent-native-upstream")).stdout.trim()).toBe(up.commit);
    const status = await source.status();
    expect(status).toMatchObject({
      prepared: true,
      changed: false,
      hasSaved: false,
      missingTools: [],
    });
    expect(await source.prepare(async () => false)).toEqual({});
  });

  it("refuses a bundled mod that is not the reviewed one", async () => {
    const f = await fixture();
    await NodeFSP.appendFile(NodePath.join(f.up.patches, "001-bridge.patch"), "+tampered\n");
    await expect(f.source.prepare(async () => true)).rejects.toThrow(/reviewed version/);
    expect((await f.source.status()).prepared).toBe(false);
  });

  it("lists the build tools the Mac still lacks and never builds without them", async () => {
    const f = await prepared();
    await NodeFSP.rm(NodePath.join(f.tools, "pod"));
    await NodeFSP.rm(NodePath.join(f.tools, "xcodebuild"));
    await fakeTools(f.tools, "3.19.0");
    await NodeFSP.rm(NodePath.join(f.tools, "pod"));
    expect((await f.source.status()).missingTools).toEqual(["flutter", "cocoapods"]);
    await expect(f.source.preview("")).rejects.toThrow(
      /Install Flutter 3\.27\.4, CocoaPods to build/,
    );
    expect(f.builds).toHaveLength(0);
  });

  it("reports the right missing tools before setup has made the data folder", async () => {
    const f = await fixture();
    await expect(NodeFSP.stat(f.base)).rejects.toThrow();
    expect(await f.source.status()).toMatchObject({ prepared: false, missingTools: [] });

    await NodeFSP.rm(NodePath.join(f.tools, "duck"));
    await NodeFSP.rm(NodePath.join(f.tools, "cargo"));
    expect((await f.source.status()).missingTools).toEqual(["rust", "duckscript"]);
    await expect(NodeFSP.stat(f.base)).rejects.toThrow();
  });
});

describe("AppFlowySource build prerequisites", () => {
  async function xcodeFixture(body: (xcode: string) => string) {
    const f = await prepared();
    await NodeFSP.writeFile(NodePath.join(f.tools, "xcodebuild"), `#!/bin/sh\n${body(f.xcode)}\n`, {
      mode: 0o755,
    });
    return f;
  }

  it("does not count the xcodebuild shim as Xcode when only the command line tools are selected", async () => {
    const f = await xcodeFixture(() => "exit 1");
    const { source } = f;
    expect((await source.status()).missingTools).toEqual(["xcode"]);
    await expect(source.preview("")).rejects.toThrow(/Install Xcode/);
    expect(f.builds).toHaveLength(0);
  });

  it("builds with an installed Xcode for that build only when another directory is selected", async () => {
    const f = await xcodeFixture((xcode) => `[ "$DEVELOPER_DIR" = "${xcode}" ] || exit 1`);
    const { source } = f;
    expect((await source.status()).missingTools).toEqual([]);
    await source.preview("");
    expect(f.buildEnvs.at(-1)?.DEVELOPER_DIR).toBe(f.xcode);
  });

  it("installs upstream's protobuf Dart plugin into the private pub cache and puts it on PATH once", async () => {
    const f = await xcodeFixture(() => "");
    const { source } = f;
    await source.preview("");
    await source.save();
    await source.preview("");
    const pubCache = NodePath.join(f.base, "pub-cache");
    expect(await NodeFSP.readFile(NodePath.join(pubCache, "dart.log"), "utf8")).toBe(
      `pub global activate protoc_plugin ${APPFLOWY_SOURCE.protocPluginVersion}\n`,
    );
    expect(f.buildEnvs.at(-1)?.PATH?.split(NodePath.delimiter)).toContain(
      NodePath.join(pubCache, "bin"),
    );
  });
});

describe("AppFlowySource edit, rebuild, keep and roll back", () => {
  it("builds the reviewed mod, renames and re-signs the edition, keeps it and rolls it back", async () => {
    const { repo, source, builds, signed, base } = await prepared();
    expect(await source.edition()).toBeNull();
    expect(await source.diff()).toBe("");

    const { editionId } = await source.preview("");
    expect(builds).toEqual(["make --profile production-mac-arm64 appflowy"]);
    const preview = await source.previewEdition();
    expect(preview?.appPath).toContain(editionId);
    const plist = await NodeFSP.readFile(
      NodePath.join(preview!.appPath, "Contents", "Info.plist"),
      "utf8",
    );
    expect(plist).toContain(APPFLOWY_EDITION_BUNDLE_ID);
    expect(plist).toContain("AppFlowy (modified)");
    expect(plist).toContain(APPFLOWY_SOURCE.version);
    expect(plist).not.toContain("0.11.4");
    expect(signed).toEqual([preview!.appPath]);
    expect(await source.edition()).toBeNull();

    await source.save();
    const first = (await source.edition())!.appPath;
    expect(first).toContain(editionId);

    const patch = await editAndReview(repo, source, "const home = 'edited';\n");
    expect(patch).toContain("+const home = 'edited';");
    await expect(source.preview("stale")).rejects.toThrow(/Review them again/);
    await source.preview(patch);
    await source.save();
    expect((await source.edition())!.appPath).not.toBe(first);

    await source.rollback();
    expect((await source.edition())!.appPath).toBe(first);
    expect(await NodeFSP.readFile(NodePath.join(repo, LIB, "home.dart"), "utf8")).toBe(
      "const home = 'stock';\n",
    );
    expect(await NodeFSP.readFile(NodePath.join(repo, LIB, "bridge.dart"), "utf8")).toContain(
      "reviewed",
    );

    await source.rollback();
    expect(await source.edition()).toBeNull();
    // Nothing is left to open, and the official release is not what comes back.
    expect(await source.status()).toMatchObject({ hasSaved: false, canRollback: false });
    await expect(
      NodeFSP.stat(NodePath.join(base, "editions", editionId, "AppFlowy.app")),
    ).rejects.toThrow();
  });

  it("refuses to review or build edits outside editable source", async () => {
    const { repo, source, builds } = await prepared();
    await NodeFSP.writeFile(NodePath.join(repo, "frontend", "pubspec.lock"), "evil\n");
    await expect(source.diff()).rejects.toThrow(/outside AppFlowy's editable source/);
    await expect(source.preview("anything")).rejects.toThrow(/outside AppFlowy's editable source/);
    expect(builds).toHaveLength(0);
  });

  it("includes new Dart files in the diff", async () => {
    const { repo, source } = await prepared();
    await NodeFSP.writeFile(NodePath.join(repo, LIB, "added.dart"), "const added = 1;\n");
    expect(await source.diff()).toContain("added.dart");
  });

  it("will not keep a preview whose source changed after the build", async () => {
    const { repo, source } = await prepared();
    const patch = await editAndReview(repo, source, "const home = 'a';\n");
    await source.preview(patch);
    await NodeFSP.writeFile(NodePath.join(repo, LIB, "home.dart"), "const home = 'b';\n");
    await expect(source.save()).rejects.toThrow(/moved after the preview/);
    expect(await source.edition()).toBeNull();
  });

  it("discard drops unsaved edits and the preview but keeps the saved edition", async () => {
    const { repo, source } = await prepared();
    await source.preview(await editAndReview(repo, source, "const home = 'a';\n"));
    await source.save();
    await source.preview(await editAndReview(repo, source, "const home = 'unsaved';\n"));
    await source.discard();
    const status = await source.status();
    expect(status).toMatchObject({ changed: false, previewReady: false, hasSaved: true });
    expect(await source.previewEdition()).toBeNull();
    expect(await NodeFSP.readFile(NodePath.join(repo, LIB, "home.dart"), "utf8")).toBe(
      "const home = 'a';\n",
    );
  });
});

describe("AppFlowy Get", () => {
  it("does not start a partial Flutter before tool repair and cancels an in-flight Xcode probe", async () => {
    const prepare = vi.fn(async () => {});
    const f = await fixture(undefined, prepare);
    const probe = Promise.withResolvers<AbortSignal | undefined>();
    const release = Promise.withResolvers<never>();
    const original = f.exec.run;
    const commands: string[] = [];
    using spy = vi.spyOn(f.exec, "run").mockImplementation((file, args, options) => {
      const name = NodePath.basename(file);
      commands.push(name);
      if (name === "xcodebuild") {
        probe.resolve(options.signal);
        options.signal?.addEventListener("abort", () => release.reject(options.signal?.reason));
        return release.promise;
      }
      return original(file, args, options);
    });
    const get = new AbortController();
    const pending = f.source.install(get.signal, () => {}).catch((error: unknown) => error);
    const signal = await probe.promise;
    get.abort();
    // Let a disconnected probe finish too, so a regression cannot hang the suite.
    if (!signal?.aborted) release.reject(new Error("probe still running"));
    expect(await pending).toBe(get.signal.reason);
    expect(commands).toEqual(["xcodebuild"]);
    expect(prepare).not.toHaveBeenCalled();
    expect(await f.source.edition()).toBeNull();
    spy.mockRestore();
    await f.source.install(new AbortController().signal, () => {});
    expect(prepare).toHaveBeenCalledOnce();
    expect(f.builds).toHaveLength(1);
    expect(await f.source.edition()).toBeTruthy();
  });

  it.each([true, false])(
    "combines both mods and rolls back independently (mentions first: %s)",
    async (first) => {
      const f = await fixture();
      const signal = new AbortController().signal;
      const template = await NodeFSP.readFile(
        NodePath.join(f.up.patches, "001-bridge.patch"),
        "utf8",
      );
      for (const mentions of [first, !first]) {
        const dir = NodePath.join(
          f.up.patches,
          mentions ? "appflowy-agent-mentions" : "appflowy-export-markdown",
        );
        await NodeFSP.mkdir(dir);
        const patch = template.replaceAll(
          "bridge.dart",
          mentions ? "agent_native/agent_mentions.dart" : "agent_native/markdown_action.dart",
        );
        await NodeFSP.writeFile(NodePath.join(dir, "changes.patch"), patch);
        const pin = NodeCrypto.hash("sha256", patch);
        await f.source.install(
          signal,
          () => {},
          undefined,
          mentions ? undefined : pin,
          mentions ? pin : undefined,
        );
      }
      expect(await f.source.edition()).toMatchObject({ markdown: true, mentions: true });
      await f.source.rollback();
      expect(await f.source.edition()).toMatchObject({ markdown: !first, mentions: first });
    },
  );

  it("upgrades a clean edition only with the pinned exporter and keeps the previous edition for rollback", async () => {
    const f = await fixture();
    const signal = new AbortController().signal;
    const install = (pin?: string) => f.source.install(signal, () => {}, undefined, pin);
    await install();
    const original = await f.source.edition();
    const dir = NodePath.join(f.up.patches, "appflowy-export-markdown");
    await NodeFSP.mkdir(dir);
    const patch = (
      await NodeFSP.readFile(NodePath.join(f.up.patches, "001-bridge.patch"), "utf8")
    ).replaceAll("bridge.dart", "agent_native/markdown_action.dart");
    await NodeFSP.writeFile(NodePath.join(dir, "changes.patch"), patch);
    const pin = NodeCrypto.hash("sha256", patch);
    await expect(install("0".repeat(64))).rejects.toThrow(/reviewed version/);
    const edit = await editAndReview(f.repo, f.source, "in progress");
    await expect(install(pin)).rejects.toThrow(/Review your AppFlowy changes/);
    expect(await f.source.diff()).toBe(edit);
    expect(await f.source.edition()).toEqual(original);
    await f.source.discard(edit);
    await install(pin);
    expect((await f.source.edition())?.markdown).toBe(true);
    await install(pin);
    expect(f.builds).toHaveLength(2);
    await f.source.rollback();
    expect(await f.source.edition()).toEqual(original);
    expect(await f.source.diff()).toBe("");
  });

  it("activates a verified first build once and reuses it without replacing a later preview", async () => {
    const f = await fixture();
    let published = 0;
    const get = () => f.source.install(new AbortController().signal, () => published++);
    expect(await get()).toBe(APPFLOWY_SOURCE.version);
    expect(published).toBe(1);
    const edition = await f.source.edition();
    expect(edition).toBeTruthy();
    expect(f.signed).toEqual([edition!.appPath, edition!.appPath]);
    expect(await f.source.previewEdition()).toBeNull();
    await f.source.preview(await editAndReview(f.repo, f.source, "draft"));
    const preview = await f.source.previewEdition();
    await get();
    expect(await f.source.edition()).toEqual(edition);
    expect(await f.source.previewEdition()).toEqual(preview);
    expect(await f.source.diff()).toContain("draft");
    expect(f.builds).toHaveLength(2);
  });

  it("cancels at the publication boundary without installing or touching a sibling and can retry", async () => {
    const f = await fixture();
    const signal = new AbortController().signal;
    const sibling = NodePath.join(f.base, "editions", "other", "draft");
    await NodeFSP.mkdir(NodePath.dirname(sibling), { recursive: true });
    await NodeFSP.writeFile(sibling, "unchanged");
    await expect(
      f.source.install(signal, () => {
        throw new Error("cancelled");
      }),
    ).rejects.toThrow("cancelled");
    expect(await f.source.edition()).toBeNull();
    expect(await NodeFSP.readdir(NodePath.dirname(NodePath.dirname(sibling)))).toEqual(["other"]);
    await f.source.install(signal, () => {});
    expect(await f.source.edition()).toBeTruthy();
    expect(await NodeFSP.readFile(sibling, "utf8")).toBe("unchanged");
  });

  it("drops only the failed build on signature rejection and accepts a verified retry", async () => {
    let reject = true;
    const f = await fixture(() => {
      if (reject) throw new Error("signature rejected");
    });
    const install = () => f.source.install(new AbortController().signal, () => {});
    await expect(install()).rejects.toThrow("signature rejected");
    expect(await f.source.edition()).toBeNull();
    expect(await NodeFSP.readdir(NodePath.join(f.base, "editions"))).toEqual([]);
    reject = false;
    expect(await install()).toBe(APPFLOWY_SOURCE.version);
  });

  it("fails before checkout when full Xcode is unavailable", async () => {
    const f = await fixture();
    await NodeFSP.rm(NodePath.join(f.tools, "xcodebuild"));
    await expect(f.source.install(new AbortController().signal, () => {})).rejects.toThrow(/Xcode/);
    expect((await f.source.status()).prepared).toBe(false);
    expect(f.builds).toHaveLength(0);
  });

  it("never builds or saves an unreviewed draft on Get", async () => {
    const f = await prepared();
    await editAndReview(f.repo, f.source, "private draft");
    await expect(f.source.install(new AbortController().signal, () => {})).rejects.toThrow(
      /changes/,
    );
    expect(await f.source.diff()).toContain("private draft");
    expect(f.builds).toHaveLength(0);
  });

  it("protects pending changes and refuses rollback until the previous edition is usable", async () => {
    const { base, repo, source } = await prepared();
    await source.preview(await editAndReview(repo, source, "const home = 'one';\n"));
    await source.save();
    await source.preview(await editAndReview(repo, source, "const home = 'two';\n"));
    await source.save();
    const activeBefore = (await source.edition())!.appPath;

    // Unstaged and untracked changes must block rollback without mutating files or edition pointer.
    await NodeFSP.writeFile(NodePath.join(repo, LIB, "home.dart"), "const home = 'draft';\n");
    await NodeFSP.writeFile(NodePath.join(repo, LIB, "untracked.dart"), "const u = 1;\n");
    expect((await source.status()).canRollback).toBe(false);
    await expect(source.rollback()).rejects.toThrow(/unsaved source changes/);
    expect((await source.edition())!.appPath).toBe(activeBefore);
    expect(await NodeFSP.readFile(NodePath.join(repo, LIB, "home.dart"), "utf8")).toBe(
      "const home = 'draft';\n",
    );
    expect(await NodeFSP.readFile(NodePath.join(repo, LIB, "untracked.dart"), "utf8")).toBe(
      "const u = 1;\n",
    );

    // Pending preview must also block rollback.
    await source.preview(await source.diff());
    expect((await source.status()).canRollback).toBe(false);
    await expect(source.rollback()).rejects.toThrow(/preview before rolling back/);
    expect((await source.edition())!.appPath).toBe(activeBefore);
    await source.discard();

    await checkNativeDiscard(
      source,
      NodePath.join(repo, LIB, "home.dart"),
      NodePath.join(repo, LIB, "extra.dart"),
      "const home = 'guard';\n",
      "const extra = 1;\n",
    );
    await checkNativeRollback(source, base, NodePath.join(repo, LIB, "home.dart"), "AppFlowy");
  });
});
