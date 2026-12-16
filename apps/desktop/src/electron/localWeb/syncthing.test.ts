// @effect-diagnostics nodeBuiltinImport:off -- Runs the page script against a stand-in document.
import * as NodeVM from "node:vm";
import { expect, it } from "vite-plus/test";
import { isLocalWebEditable, isLocalWebId } from "@t3tools/shared/localWebApps";
import { privateConfig, summaryScript, syncthing } from "./syncthing.ts";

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
    expect(release.entrySha256).not.toBe("0".repeat(64));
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
  expect(syncthing.mods?.map((mod) => mod.id)).toEqual(["sync-summary", "larger-text"]);
  expect(syncthing.mods?.[0]?.script).toBe(summaryScript);
  expect(summaryScript).not.toMatch(/https?:\/\//);
  expect(summaryScript).not.toContain("innerHTML");
  expect(summaryScript).not.toMatch(/method:\s*["'](?!GET)/);
});

async function summary(states: Record<string, string>, fail = false) {
  const line: { textContent: string; isConnected: boolean; setAttribute: () => void; style: object } = {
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
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { line, requests };
}

it("summarizes folder health with read-only requests to its own origin", async () => {
  const { line, requests } = await summary({ a: "idle", b: "syncing", c: "error", d: "idle" });
  expect(line.textContent).toBe("4 folders: 2 up to date, 1 working, 1 need attention.");
  expect(requests.every((path) => path.startsWith("/rest/"))).toBe(true);
});

it("says so when nothing is shared or the status cannot be read", async () => {
  expect((await summary({})).line.textContent).toBe("No folders are shared yet.");
  expect((await summary({ a: "idle" }, true)).line.textContent).toBe("Sync status is not available right now.");
});
