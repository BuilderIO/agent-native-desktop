// @effect-diagnostics nodeBuiltinImport:off -- Runs the page script against a stand-in document.
import * as NodeVM from "node:vm";
import { expect, it, vi } from "vite-plus/test";
import { isLocalWebEditable, isLocalWebId } from "@t3tools/shared/localWebApps";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { createLocalWebApp, localWebEnv, seedProfileFiles } from "../LocalWebApp.ts";
import { createLocalWebApps } from "./index.ts";
import { helpScript, privateConfig, summaryScript, syncthing } from "./syncthing.ts";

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
  expect(isLocalWebId(syncthing.id)).toBe(true);
  expect(isLocalWebEditable(syncthing.id)).toBe(false);
});

it("ships two starter mods that only add to the page", () => {
  expect(syncthing.mods?.map((mod) => mod.id)).toEqual(["sync-summary", "sync-help"]);
  expect(syncthing.mods?.[0]?.script).toBe(summaryScript);
  expect(syncthing.mods?.[1]?.script).toBe(helpScript);
  for (const script of [summaryScript, helpScript]) {
    expect(script).not.toMatch(/https?:\/\//);
    expect(script).not.toContain("innerHTML");
    expect(script).not.toMatch(/method:\s*["']/);
  }
  expect(syncthing.mods?.every((mod) => mod.style === undefined)).toBe(true);
});

async function summary(states: Record<string, string>, fail = false) {
  const line: {
    textContent: string;
    isConnected: boolean;
    setAttribute: () => void;
    style: object;
  } = {
    textContent: "",
    isConnected: false,
    setAttribute: () => {},
    style: {},
  };
  const requests: string[] = [];
  const document = {
    hidden: false,
    readyState: "complete",
    body: {
      firstChild: null,
      insertBefore: (node: typeof line) => {
        node.isConnected = true;
      },
    },
    createElement: () => line,
    addEventListener: () => {},
  };
  const fetch = async (path: string) => {
    requests.push(path);
    if (fail) return { ok: false, json: async () => ({}) };
    if (path === "/rest/config/folders")
      return { ok: true, json: async () => Object.keys(states).map((id) => ({ id })) };
    const id = decodeURIComponent(path.split("folder=")[1] ?? "");
    return { ok: true, json: async () => ({ state: states[id] }) };
  };
  NodeVM.runInNewContext(summaryScript, {
    document,
    fetch,
    Promise,
    Set,
    Error,
    String,
    encodeURIComponent,
    decodeURIComponent,
    setInterval: () => 0,
  });
  for (let turn = 0; turn < 50; turn++) await Promise.resolve();
  return { line, requests };
}

it("summarizes folder health with read-only requests to its own origin", async () => {
  const { line, requests } = await summary({ a: "idle", b: "syncing", c: "error", d: "idle" });
  expect(line.textContent).toBe("4 folders: 2 up to date, 1 working, 1 need attention.");
  expect(requests.every((path) => path.startsWith("/rest/"))).toBe(true);
});

it("says so when nothing is shared or the status cannot be read", async () => {
  expect((await summary({})).line.textContent).toBe("No folders are shared yet.");
  expect((await summary({ a: "idle" }, true)).line.textContent).toBe(
    "Sync status is not available right now.",
  );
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
