// oxlint-disable effecttsgo/node-builtin-import -- Runs the page script against a stand-in document.
import * as NodeVM from "node:vm";
import { expect, it, vi } from "vite-plus/test";
import { isLocalWebEditable, isLocalWebId } from "@t3tools/shared/localWebApps";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { createLocalWebApp, localWebEnv, seedProfileFiles } from "../LocalWebApp.ts";
import { createLocalWebApps } from "./index.ts";
import {
  ignoreMatcher,
  ignoreScript,
} from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/syncthingIgnores.ts";
import { helpScript, privateConfig, syncthing } from "./syncthing.ts";

vi.mock("../AppTab.ts", () => ({ createAppTab: (app: unknown) => app }));

const context = {
  socket: "/tmp/anw-x/s",
  profile: "/profile",
  runtime: "/runtime",
  secret: "secret",
};

it("pins one official release per architecture by archive and by binary", () => {
  for (const arch of ["arm64", "x64"] as const) {
    const release = syncthing.release[arch]!;
    const name = arch === "x64" ? "amd64" : "arm64";
    expect(release.url).toBe(
      `https://github.com/syncthing/syncthing/releases/download/v2.2.0/syncthing-macos-${name}-v2.2.0.zip`,
    );
    expect(release.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(release.entrySha256).toMatch(/^[a-f0-9]{64}$/);
    expect(release.bytes).toBeGreaterThan(1_000_000);
    expect(release.extract).toEqual([release.entry]);
    expect(release.entry).toBe(`syncthing-macos-${name}-v2.2.0/syncthing`);
  }
});

it("serves only over a private socket and keeps every file inside the profile", () => {
  const args = syncthing.run.args(context);
  expect(args[args.indexOf("--home") + 1]).toBe("/profile/syncthing");
  expect(args[args.indexOf("--gui-address") + 1]).toBe("unix:///tmp/anw-x/s");
  for (const flag of ["--no-browser", "--no-upgrade", "--no-restart", "--no-port-probing"])
    expect(args).toContain(flag);
  expect(args.join(" ")).not.toContain("secret");
  expect(syncthing.run.env?.(context)).toEqual({ STGUIAPIKEY: "secret", STNOUPGRADE: "1" });
  expect(syncthing.run.upstreamHeaders?.(context)).toEqual({ "x-api-key": "secret" });
  expect(syncthing.run.folders).toEqual(["syncthing"]);
  expect(syncthing.run.ready).toBe("/rest/noauth/health");
  expect(syncthing.run.websockets).toBeUndefined();
});

it("starts with discovery, relays, port mapping and reporting off and no folder shared", () => {
  const files = syncthing.run.files?.(context);
  expect(Object.keys(files ?? {})).toEqual(["syncthing/config.xml"]);
  expect(files?.["syncthing/config.xml"]).toBe(privateConfig);
  for (const off of [
    "globalAnnounceEnabled",
    "localAnnounceEnabled",
    "relaysEnabled",
    "natEnabled",
    "crashReportingEnabled",
  ])
    expect(privateConfig).toContain(`<${off}>false</${off}>`);
  expect(privateConfig).toContain("<urAccepted>-1</urAccepted>");
  expect(privateConfig).toContain("<listenAddress>tcp://127.0.0.1:0</listenAddress>");
  expect(privateConfig).toContain('<gui enabled="true" tls="false">');
  expect(privateConfig).toContain("<address>127.0.0.1:0</address>");
  expect(privateConfig).toContain("<unixSocketPermissions>0600</unixSocketPermissions>");
  expect(privateConfig).not.toContain("<folder");
  expect(privateConfig).not.toContain("<device");
});

it("registers a manifest id the launcher knows, with prompt editing closed", () => {
  expect(syncthing.mods?.map((mod) => mod.id)).toEqual(["sync-help", "test-ignores"]);
  expect(isLocalWebId(syncthing.id)).toBe(true);
  expect(isLocalWebEditable(syncthing.id)).toBe(false);
});

it("ships a report mod that only adds to the page", () => {
  expect(syncthing.mods?.[1]?.script).toBe(ignoreScript);
  expect(syncthing.mods?.[0]?.script).toBe(helpScript);
  expect(helpScript).not.toMatch(/https?:\/\//);
  expect(helpScript).not.toContain("innerHTML");
  expect(helpScript).not.toMatch(/method:\s*["']/);
  expect(syncthing.mods?.every((mod) => mod.style === undefined)).toBe(true);
});

it("previews only safe states and counts, then copies that exact snapshot on demand", async () => {
  const answers: Record<string, unknown> = {
    "/rest/config/folders": [
      { id: "private", label: "Taxes", path: "/Users/x/Taxes" },
      { id: "other" },
    ],
    "/rest/db/status?folder=private": {
      state: "idle",
      needFiles: 2,
      errors: 1,
      error: "/Users/x/Taxes/a.pdf",
    },
    "/rest/db/status?folder=other": { state: "/Users", needFiles: "Taxes", errors: "ABCDEFG" },
    "/rest/system/connections": {
      connections: { ABCDEFG: { connected: true }, HIJKLMN: { connected: false } },
    },
    "/rest/system/error": { errors: [{ message: "/Users/x/Taxes failed" }] },
  };
  const fetch = vi.fn(async (path: string) => ({
    ok: path in answers,
    json: async () => answers[path],
  }));
  const writeText = vi.fn();
  const preview = { value: "", isConnected: true, classList: { remove: vi.fn() } };
  const click = vi.fn();
  const copy = { prop: () => copy, on: click, text: vi.fn() };
  const open = vi.fn();
  const modal = {
    one: vi.fn(),
    appendTo: () => modal,
    modal: vi.fn(),
    find: (selector: string) => (selector === "textarea" ? [preview] : copy),
  };
  const support = {};
  const jQuery = (element: unknown) => {
    if (element === support) return { closest: () => ({ after: vi.fn() }) };
    if (element === "<li>") return { append: vi.fn() };
    return String(element).startsWith("<a ") ? { on: open } : modal;
  };
  NodeVM.runInNewContext(helpScript, {
    document: { readyState: "complete", querySelector: () => support, getElementById: () => null },
    window: { jQuery },
    fetch,
    navigator: { clipboard: { writeText } },
  });
  expect(fetch).not.toHaveBeenCalled();
  await open.mock.calls[0]![1]({ preventDefault() {} });
  expect(writeText).not.toHaveBeenCalled();
  expect(preview.value).toBe(
    [
      "Syncthing sync report",
      "Folder 1: idle | Files to sync: 2 | Errors: 1",
      "Folder 2: unknown | Files to sync: unknown | Errors: unknown",
      "Devices connected: 1 of 2",
      "Recent system errors: 1",
    ].join("\n"),
  );
  answers["/rest/config/folders"] = [];
  await click.mock.calls[0]![1]();
  expect(writeText).toHaveBeenCalledExactlyOnceWith(preview.value);
});

it("passes only the launch's own ST variables and none inherited from the person's shell", () => {
  vi.stubEnv("STGUIADDRESS", "0.0.0.0:8384");
  vi.stubEnv("STHOMEDIR", "/Users/someone/.config/syncthing");
  vi.stubEnv("STNORESTART", "0");
  try {
    const env = { ...localWebEnv("/profile"), ...syncthing.run.env?.(context) };
    expect(
      Object.keys(env)
        .filter((name) => name.startsWith("ST"))
        .sort(),
    ).toEqual(["STGUIAPIKEY", "STNOUPGRADE"]);
    expect(env.HOME).toBe("/profile/home");
  } finally {
    vi.unstubAllEnvs();
  }
});

it("seeds the private config once, owner-only, and never overwrites the person's later changes", async () => {
  const profile = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "syncthing-seed-"));
  try {
    const files = syncthing.run.files!(context);
    await seedProfileFiles(profile, files);
    const file = NodePath.join(profile, "syncthing", "config.xml");
    expect(await NodeFSP.readFile(file, "utf8")).toBe(privateConfig);
    expect((await NodeFSP.stat(file)).mode & 0o777).toBe(0o600);
    await NodeFSP.writeFile(
      file,
      '<configuration version="52"><options><relaysEnabled>true</relaysEnabled></options></configuration>',
    );
    await seedProfileFiles(profile, files);
    expect(await NodeFSP.readFile(file, "utf8")).toContain("<relaysEnabled>true</relaysEnabled>");
  } finally {
    await NodeFSP.rm(profile, { recursive: true, force: true });
  }
});

it("changes the page with styles only: a script is refused when published and ignored at launch", async () => {
  expect(syncthing.stylesOnly).toBe(true);
  expect(syncthing.promptHint).toContain("mod.css only");
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "syncthing-styles-"));
  try {
    const apps = createLocalWebApps((id) => NodePath.join(root, id));
    const step = (action: string, workspace?: string, reviewedPatch?: string) =>
      apps.edit(action, "syncthing", { workspace, reviewedPatch }) as Promise<{
        workspace?: string;
        patch?: string;
        applied?: boolean;
      }>;
    const { workspace = "" } = await step("localWebEditWorkspace");
    expect(await NodeFSP.readFile(NodePath.join(workspace, "AGENTS.md"), "utf8")).toContain(
      "mod.css only",
    );

    await NodeFSP.writeFile(NodePath.join(workspace, "mod.js"), "document.title = 'x'");
    const scripted = (await step("editorReview", workspace)).patch ?? "";
    await expect(step("editorApplyDraft", workspace, scripted)).rejects.toThrow(
      "style changes only",
    );
    await expect(
      NodeFSP.stat(NodePath.join(root, "syncthing", "custom", "mod.js")),
    ).rejects.toThrow();
    await NodeFSP.rm(NodePath.join(workspace, "mod.js"));

    await NodeFSP.writeFile(NodePath.join(workspace, "mod.css"), "nav.navbar{background:#222}");
    const { patch = "" } = await step("editorReview", workspace);
    expect(await step("editorApplyDraft", workspace, patch)).toEqual({ applied: true });
    const slot = NodePath.join(root, "syncthing", "custom");
    expect(await NodeFSP.readFile(NodePath.join(slot, "mod.css"), "utf8")).toBe(
      "nav.navbar{background:#222}",
    );

    await NodeFSP.rm(NodePath.join(slot, "mod.css"));
    await NodeFSP.writeFile(NodePath.join(slot, "mod.js"), "alert(1)");
    const base = NodePath.join(root, "syncthing");
    const ids = async (manifest: typeof syncthing) =>
      (await createLocalWebApp(base, manifest).mods()).map((mod) => mod.id);
    expect(await ids({ ...syncthing, stylesOnly: false })).toContain("custom");
    expect(await ids(syncthing)).not.toContain("custom");
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});

it.each([
  [
    "// keep covers\n!(?i)/art/Cover.png\n*.png",
    "art/cover.png",
    "Included",
    "!(?i)/art/Cover.png",
  ],
  ["*.png\n!logo.png", "icons/logo.png", "Ignored", "*.png"],
  ["/cache/", "nested/cache/item", "Included", "No match"],
  ["/cache/", "cache", "Included", "No match"],
  ["/cache/", "cache/item", "Ignored", "/cache/"],
  ["a/*.txt", "a/b/c.txt", "Included", "No match"],
  ["a/**/c.txt", "a/b/d/c.txt", "Ignored", "a/**/c.txt"],
  ["c/**/x.log", "c/x.log", "Ignored", "c/**/x.log"],
  ["c/**/x.log", "z/c/x.log", "Included", "No match"],
  ["**/notes", "notes/file", "Ignored", "**/notes"],
  ["(?d)(?i)*.tmp", "one/A.TMP", "Ignored", "(?d)(?i)*.tmp"],
  ["*.tmp", "A.TMP", "Included", "No match"],
  ["!keep\n#include more\n*", "keep", "Included", "!keep"],
  ["!keep\n#include more\n*", "other", "Unknown", "#include more"],
])("tests %s against %s in file order", (patterns, path, status, line) => {
  const match = NodeVM.runInNewContext(ignoreMatcher)(patterns, "Linux");
  expect(match(path)).toEqual({ status, line });
});

it("uses Syncthing's default case folding and normalization on macOS", () => {
  const match = NodeVM.runInNewContext(ignoreMatcher)("Café", "MacIntel");
  expect(match("CAFE\u0301")).toEqual({ status: "Ignored", line: "Café" });
});
