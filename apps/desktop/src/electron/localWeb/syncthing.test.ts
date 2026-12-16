// @effect-diagnostics nodeBuiltinImport:off -- Runs the page script against a stand-in document.
import * as NodeVM from "node:vm";
import { expect, it } from "vite-plus/test";
import { isLocalWebEditable, isLocalWebId } from "@t3tools/shared/localWebApps";
import { helpScript, privateConfig, summaryScript, syncthing } from "./syncthing.ts";

const context = { socket: "/tmp/anw-x/s", profile: "/profile", secret: "secret" };

it("pins one official release per architecture by archive and by binary", () => {
  for (const arch of ["arm64", "x64"] as const) {
    const release = syncthing.release[arch];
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
  expect(privateConfig).not.toContain("<folder");
  expect(privateConfig).not.toContain("<device");
});

it("registers a manifest id the launcher knows, with Get hidden until it can be edited", () => {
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

it("copies a count-only status for an assistant only when the button is clicked", async () => {
  let click: () => Promise<void> = async () => {};
  let copied = "";
  const button = {
    type: "",
    textContent: "",
    style: {},
    addEventListener: (_: string, handler: () => Promise<void>) => {
      click = handler;
    },
  };
  const requests: string[] = [];
  const document = {
    readyState: "complete",
    createElement: () => button,
    body: { appendChild: () => {} },
    addEventListener: () => {},
  };
  const answers: Record<string, unknown> = {
    "/rest/config/folders": [{ id: "secret-folder-id", label: "Taxes", path: "/Users/x/Taxes" }],
    "/rest/db/status?folder=secret-folder-id": {
      state: "idle",
      needFiles: 2,
      errors: 1,
      error: "/Users/x/Taxes/a.pdf",
    },
    "/rest/system/connections": {
      connections: { ABCDEFG: { connected: true }, HIJKLMN: { connected: false } },
    },
    "/rest/system/error": { errors: [{ message: "/Users/x/Taxes failed" }] },
  };
  const fetch = async (path: string) => {
    requests.push(path);
    return { ok: path in answers, json: async () => answers[path] };
  };
  NodeVM.runInNewContext(helpScript, {
    document,
    fetch,
    navigator: { clipboard: { writeText: async (text: string) => (copied = text) } },
    Promise,
    Error,
    String,
    Object,
    encodeURIComponent,
  });
  expect(requests).toEqual([]);
  await click();
  expect(copied).toBe(
    "Syncthing status for sync help:\nFolder 1: idle, 2 files to sync, 1 errors\nOther devices: 2 listed, 1 connected.\nRecent system errors: 1.",
  );
  for (const private_ of ["Taxes", "secret-folder-id", "ABCDEFG", "/Users"])
    expect(copied).not.toContain(private_);
  expect(button.textContent).toBe("Copied. Paste it into the assistant chat.");
});
