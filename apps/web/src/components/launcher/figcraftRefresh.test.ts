import { afterEach, expect, it, vi } from "vite-plus/test";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { isClassicTools, refreshFigcraft } from "./figcraftRefresh";

const host = vi.hoisted(() => ({ source: vi.fn(), busy: false }));
vi.mock("./sourceClient", () => ({ source: host.source }));
vi.mock("./reviewedGetQueue", () => ({ hasPendingGets: () => host.busy }));

const origin = "t3code-dev://figcraft.artcraft.invalid";
const spec = editorSourceById("figcraft")!;
const saved = { saved: true, editionUrl: origin + "/", version: spec.version };

afterEach(() => {
  host.busy = false;
  host.source.mockReset();
  vi.unstubAllGlobals();
});

function fixture() {
  vi.stubGlobal("window", { location: { protocol: "t3code-dev:" } });
  host.source.mockResolvedValue(saved);
  const calls: string[] = [];
  const controller = new AbortController();
  function frame(action: string) {
    const probe = vi.fn(() => true);
    const guest = {
      src: origin + "/?control",
      isConnected: true,
      inert: false,
      contentWindow: {
        postMessage: (
          message: { action: string; channel: string },
          target: string,
          [port]: [MessagePort],
        ) => {
          calls.push(message.action);
          port.postMessage(
            target === origin &&
              message.action === action &&
              message.channel === "figcraft:tabs" &&
              probe(),
          );
          port.close();
        },
      },
    } as unknown as HTMLIFrameElement;
    return { guest, probe };
  }
  const original = frame("probe-stock");
  const candidate = frame("probe-classic");
  const stage = vi.fn(async () => candidate.guest);
  const activate = vi.fn();
  const run = () => refreshFigcraft(original.guest, stage, activate, controller.signal);
  return { original, candidate, controller, stage, activate, run, calls };
}

it("only accepts a saved Classic tools guest between two fresh document checks", async () => {
  expect(isClassicTools(new Set(["figcraft:" + spec.reviewedPatchSha256]))).toBe(true);
  expect(isClassicTools(new Set(["figcraft:other"]))).toBe(false);
  const f = fixture();
  await f.run();
  expect(f.calls).toEqual(["probe-stock", "probe-classic", "probe-stock"]);
  expect(host.source).toHaveBeenCalledTimes(2);
  expect(f.activate).toHaveBeenCalledExactlyOnceWith(spec.version);
});

it.each(["used", "edit during staging", "unverified", "stale", "cancelled", "new job", "preview"])(
  "keeps the live frame on %s",
  async (reason) => {
    const f = fixture();
    if (reason === "used") f.original.probe.mockReturnValue(false);
    if (reason === "edit during staging")
      f.original.probe.mockReturnValueOnce(true).mockReturnValue(false);
    if (reason === "unverified") f.candidate.probe.mockReturnValue(false);
    if (reason === "preview") host.source.mockResolvedValue({ ...saved, preview: true });
    if (reason === "stale")
      host.source.mockResolvedValueOnce(saved).mockResolvedValue({ ...saved, saved: false });
    if (reason === "cancelled" || reason === "new job")
      f.stage.mockImplementation(async () => {
        if (reason === "new job") host.busy = true;
        else f.controller.abort();
        return f.candidate.guest;
      });
    await f.run();
    if (reason === "used" || reason === "preview") expect(f.stage).not.toHaveBeenCalled();
    expect(f.original.guest.inert).toBe(false);
    expect(f.activate).not.toHaveBeenCalled();
  },
);
