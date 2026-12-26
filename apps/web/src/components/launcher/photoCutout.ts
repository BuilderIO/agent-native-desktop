import { randomUUID } from "~/lib/utils";
import {
  cutoutId,
  validCutoutRequest,
  type CutoutReply,
  type CutoutRequest,
} from "@agent-native/shell/photoCutout";

type LocalCutout = (request: CutoutRequest) => Promise<CutoutReply>;

function desktopCutout() {
  const host = window as Window & { launcherPackages?: { cutout?: LocalCutout } };
  return host.launcherPackages?.cutout;
}

export function attachPhotoCutout(
  port: MessagePort,
  url: string,
  lifetime: AbortSignal,
  active: () => boolean,
  invoke = desktopCutout(),
) {
  if (lifetime.aborted || url !== window.location.protocol + "//photocraft.artcraft.invalid/")
    return;
  let running: { guest: string; host: string } | undefined;

  function reply(id: string, result: CutoutReply) {
    if (lifetime.aborted) return;
    port.postMessage(
      { type: "cutoutResult", id, ...result },
      "mask" in result ? [result.mask] : [],
    );
  }

  function cancel() {
    const job = running;
    running = undefined;
    if (job && invoke)
      void invoke({ type: "cutout", action: "cancel", id: job.host }).catch(() => undefined);
  }

  async function receive({ data }: MessageEvent) {
    if (data?.type !== "cutout" || !cutoutId(data.id)) return;
    const id: string = data.id;
    if (!validCutoutRequest(data)) return reply(id, { error: "invalid_image" });
    if (data.action === "cancel") {
      if (running?.guest === id) {
        cancel();
        reply(id, { error: "cancelled" });
      }
      return;
    }
    if (!invoke) {
      if (data.action === "status")
        return reply(id, { available: false, maxPixels: 0, maxDimension: 0 });
      return reply(id, { error: "unavailable" });
    }
    if (data.action === "status") {
      try {
        const status = await invoke(data);
        if ("available" in status) return reply(id, status);
      } catch {
        // A host without the local operation should leave PhotoCraft's own cutout available.
      }
      return reply(id, { available: false, maxPixels: 0, maxDimension: 0 });
    }
    if (data.action !== "run" || !active()) return reply(id, { error: "unavailable" });
    if (running) {
      if (running.guest !== id) reply(id, { error: "busy" });
      return;
    }

    // The shell chooses an unguessable host id so two tabs can both use the same guest id.
    const job = { guest: id, host: randomUUID() };
    running = job;
    try {
      const result = await invoke({ ...data, id: job.host });
      if (running !== job) return;
      // The original port owns the reply even after the user switches tabs.
      if ("error" in result) return reply(id, result);
      if (
        "mask" in result &&
        result.mask instanceof ArrayBuffer &&
        result.mask.byteLength === data.width * data.height
      )
        return reply(id, result);
      reply(id, { error: "failed" });
    } catch {
      if (running === job) reply(id, { error: "failed" });
    } finally {
      if (running === job) running = undefined;
    }
  }

  lifetime.addEventListener("abort", cancel, { once: true });
  port.addEventListener("close", cancel, { signal: lifetime });
  port.addEventListener("message", receive, { signal: lifetime });
}
