import { beforeEach, expect, it, vi } from "vite-plus/test";
import { createOpenCode } from "./OpenCode.ts";
import { startOpenCodeGateway } from "./OpenCodeGateway.ts";
import { startOpenCodeServer } from "./OpenCodeRuntime.ts";

vi.mock("./AppTab.ts", () => ({ createAppTab: (app: unknown) => app }));
vi.mock("./OpenCodeRuntime.ts", () => ({ startOpenCodeServer: vi.fn() }));
vi.mock("./OpenCodeGateway.ts", () => ({ startOpenCodeGateway: vi.fn() }));

const server = () => ({
  origin: "http://127.0.0.1:5000",
  password: "secret",
  version: "2.5.1",
  exited: Promise.resolve(),
  stop: vi.fn(async () => {}),
});
const gateway = () => ({
  origin: "http://127.0.0.1:6000",
  url: "http://127.0.0.1:6000/",
  close: vi.fn(async () => {}),
});
type Started = { origin: string; version: string; stop(): Promise<void> };
const start = (options?: Parameters<typeof createOpenCode>[1]) =>
  (
    createOpenCode("root", options) as unknown as {
      start(signal: AbortSignal): Promise<Started>;
    }
  ).start(new AbortController().signal);

beforeEach(() => {
  vi.mocked(startOpenCodeServer).mockReset();
  vi.mocked(startOpenCodeGateway).mockReset();
});

it("opens the gateway, never the server, and stops both", async () => {
  const upstream = server();
  const front = gateway();
  vi.mocked(startOpenCodeServer).mockResolvedValue(upstream);
  vi.mocked(startOpenCodeGateway).mockResolvedValue(front);
  const tab = await start();
  expect(tab.origin).toBe(front.origin);
  expect(vi.mocked(startOpenCodeGateway).mock.calls[0]![0]).toEqual({
    upstream: upstream.origin,
    password: "secret",
  });
  await tab.stop();
  expect(front.close).toHaveBeenCalled();
  expect(upstream.stop).toHaveBeenCalled();
});

it("serves a kept edition and reports its version", async () => {
  vi.mocked(startOpenCodeServer).mockResolvedValue(server());
  vi.mocked(startOpenCodeGateway).mockResolvedValue(gateway());
  const tab = await start({
    activeFrontendDist: async () => ({
      dir: "/kept",
      id: "a",
      preview: false,
      version: "2.5.1+mod",
    }),
  });
  expect(vi.mocked(startOpenCodeGateway).mock.calls[0]![0]).toMatchObject({ dist: "/kept" });
  expect(tab.version).toBe("2.5.1+mod");
});

it("falls back to the stock app when the kept edition is damaged", async () => {
  vi.mocked(startOpenCodeServer).mockResolvedValue(server());
  vi.mocked(startOpenCodeGateway)
    .mockRejectedValueOnce(new Error("Invalid OpenCode edition."))
    .mockResolvedValueOnce(gateway());
  const tab = await start({
    activeFrontendDist: async () => ({ dir: "/damaged", id: "a", preview: false, version: "x" }),
  });
  expect(vi.mocked(startOpenCodeGateway).mock.calls[1]![0]).not.toHaveProperty("dist");
  expect(tab.origin).toBe("http://127.0.0.1:6000");
});

it("stops the server when the gateway cannot start", async () => {
  const upstream = server();
  vi.mocked(startOpenCodeServer).mockResolvedValue(upstream);
  vi.mocked(startOpenCodeGateway).mockRejectedValue(new Error("bind failed"));
  await expect(start()).rejects.toThrow("bind failed");
  expect(upstream.stop).toHaveBeenCalled();
});
