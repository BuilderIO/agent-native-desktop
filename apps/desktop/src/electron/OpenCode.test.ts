// oxlint-disable effecttsgo/node-builtin-import -- Each launch is checked against a real profile folder.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { createOpenCode } from "./OpenCode.ts";
import { OPEN_CODE_TOKEN_HEADER, startOpenCodeGateway } from "./OpenCodeGateway.ts";
import { startOpenCodeServer } from "./OpenCodeRuntime.ts";

vi.mock("./AppTab.ts", () => ({ createAppTab: (app: unknown) => app }));
vi.mock("./OpenCodeRuntime.ts", () => ({ startOpenCodeServer: vi.fn() }));
vi.mock("./OpenCodeGateway.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./OpenCodeGateway.ts")>()),
  startOpenCodeGateway: vi.fn(),
}));

const server = () => ({
  origin: "http://127.0.0.1:5000",
  password: "secret",
  version: "2.5.1",
  exited: Promise.resolve(),
  stop: vi.fn(async () => {}),
});
const gateway = (port = 6000) => ({
  origin: `http://127.0.0.1:${port}`,
  url: `http://127.0.0.1:${port}/`,
  close: vi.fn(async () => {}),
});
type Started = {
  origin: string;
  url: string;
  version: string;
  guest: { storage: string; headers: Record<string, string> };
  stop(): Promise<void>;
};
let root = "";
const open = (options?: Parameters<typeof createOpenCode>[1], at = root) =>
  (
    createOpenCode(at, options) as unknown as {
      start(signal: AbortSignal): Promise<Started>;
    }
  ).start(new AbortController().signal);
const gatewayCall = (index = 0) => vi.mocked(startOpenCodeGateway).mock.calls[index]![0];
const busy = () => Object.assign(new Error("listen EADDRINUSE"), { code: "EADDRINUSE" });

beforeEach(async () => {
  root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "opencode-launch-"));
  vi.mocked(startOpenCodeServer).mockReset();
  vi.mocked(startOpenCodeGateway)
    .mockReset()
    .mockImplementation(async (options) => gateway(options.port));
});
afterEach(() => NodeFSP.rm(root, { recursive: true, force: true }));

it("opens the gateway, never the server, and stops both", async () => {
  const upstream = server();
  vi.mocked(startOpenCodeServer).mockResolvedValue(upstream);
  const front = gateway(6000);
  vi.mocked(startOpenCodeGateway).mockResolvedValue(front);
  const tab = await open();
  expect(tab.origin).toBe(front.origin);
  expect(gatewayCall()).toMatchObject({ upstream: upstream.origin, password: "secret" });
  await tab.stop();
  expect(front.close).toHaveBeenCalled();
  expect(upstream.stop).toHaveBeenCalled();
});

it("hands the guest this launch's token and its own storage, never the server password", async () => {
  vi.mocked(startOpenCodeServer).mockImplementation(async () => server());
  const first = await open();
  const second = await open();
  const token = gatewayCall(0).token;
  expect(first.guest.storage).toBe(NodePath.join(root, "web"));
  expect(first.guest.headers).toEqual({ [OPEN_CODE_TOKEN_HEADER]: token });
  expect(token).toMatch(/^[\w-]{40,}$/);
  expect(gatewayCall(1).token).not.toBe(token);
  expect(JSON.stringify([first, second])).not.toContain("secret");
  expect(token).not.toContain("secret");
  expect((await NodeFSP.stat(first.guest.storage)).isDirectory()).toBe(true);
});

it("keeps one origin across launches by binding the port the profile chose", async () => {
  vi.mocked(startOpenCodeServer).mockImplementation(async () => server());
  const first = await open();
  const port = gatewayCall(0).port!;
  expect(port).toBeGreaterThanOrEqual(20_000);
  expect(port).toBeLessThan(45_000);
  expect(await NodeFSP.readFile(NodePath.join(root, "gateway-port"), "utf8")).toBe(String(port));
  const second = await open();
  expect(gatewayCall(1).port).toBe(port);
  expect(second.origin).toBe(first.origin);
});

it("gives another profile its own port and storage", async () => {
  vi.mocked(startOpenCodeServer).mockImplementation(async () => server());
  const other = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "opencode-other-"));
  try {
    const a = await open();
    const b = await open(undefined, other);
    expect(b.guest.storage).toBe(NodePath.join(other, "web"));
    expect(b.guest.storage).not.toBe(a.guest.storage);
    expect(gatewayCall(1).token).not.toBe(gatewayCall(0).token);
  } finally {
    await NodeFSP.rm(other, { recursive: true, force: true });
  }
});

it("moves the profile to a new port, and keeps it, when another process holds the old one", async () => {
  vi.mocked(startOpenCodeServer).mockImplementation(async () => server());
  await NodeFSP.writeFile(NodePath.join(root, "gateway-port"), "30001");
  vi.mocked(startOpenCodeGateway).mockImplementation(async (options) => {
    if (options.port === 30001) throw busy();
    return gateway(options.port);
  });
  const tab = await open();
  const moved = gatewayCall(1).port!;
  expect(gatewayCall(0).port).toBe(30001);
  expect(moved).not.toBe(30001);
  expect(tab.origin).toBe(`http://127.0.0.1:${moved}`);
  expect(await NodeFSP.readFile(NodePath.join(root, "gateway-port"), "utf8")).toBe(String(moved));
});

it("ignores a damaged port file and keeps other bind errors", async () => {
  vi.mocked(startOpenCodeServer).mockImplementation(async () => server());
  for (const damaged of ["", "abc", "80", "99999", "1.5"]) {
    await NodeFSP.writeFile(NodePath.join(root, "gateway-port"), damaged);
    vi.mocked(startOpenCodeGateway).mockClear();
    await open();
    expect(gatewayCall().port).toBeGreaterThanOrEqual(20_000);
  }
  const upstream = server();
  vi.mocked(startOpenCodeServer).mockResolvedValue(upstream);
  vi.mocked(startOpenCodeGateway).mockRejectedValue(new Error("EACCES"));
  await expect(open()).rejects.toThrow("EACCES");
  expect(upstream.stop).toHaveBeenCalled();
});

it("serves a kept edition and reports its version", async () => {
  vi.mocked(startOpenCodeServer).mockResolvedValue(server());
  const tab = await open({
    activeFrontendDist: async () => ({
      dir: "/kept",
      id: "a",
      preview: false,
      version: "2.5.1+mod",
    }),
  });
  expect(gatewayCall()).toMatchObject({ dist: "/kept" });
  expect(tab.version).toBe("2.5.1+mod");
});

it("falls back to the stock app, on the same token and port, when the kept edition is damaged", async () => {
  vi.mocked(startOpenCodeServer).mockResolvedValue(server());
  vi.mocked(startOpenCodeGateway)
    .mockReset()
    .mockRejectedValueOnce(new Error("Invalid OpenCode edition."))
    .mockImplementation(async (options) => gateway(options.port));
  const tab = await open({
    activeFrontendDist: async () => ({ dir: "/damaged", id: "a", preview: false, version: "x" }),
  });
  expect(gatewayCall(1)).not.toHaveProperty("dist");
  expect(gatewayCall(1).token).toBe(gatewayCall(0).token);
  expect(tab.guest.headers[OPEN_CODE_TOKEN_HEADER]).toBe(gatewayCall(1).token);
});

it("stops the server when the gateway cannot start", async () => {
  const upstream = server();
  vi.mocked(startOpenCodeServer).mockResolvedValue(upstream);
  vi.mocked(startOpenCodeGateway).mockRejectedValue(new Error("bind failed"));
  await expect(open()).rejects.toThrow("bind failed");
  expect(upstream.stop).toHaveBeenCalled();
});
