// oxlint-disable effecttsgo/node-builtin-import -- Only the managed runtime is removable. The project is user data.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Electron from "electron";
import { bindAppGateway } from "./AppGateway.ts";
import { createAppTab } from "./AppTab.ts";
import { startHyperFramesGateway } from "./HyperFramesGateway.ts";
import { startStudio } from "./HyperFramesRuntime.ts";

export interface HyperFramesFrontendEdition {
  readonly dir: string;
  readonly id: string;
  readonly preview: boolean;
  readonly version?: string;
}

export interface CreateHyperFramesOptions {
  readonly onFallback?: () => void;
  readonly activeFrontendDist?: () => Promise<HyperFramesFrontendEdition | undefined>;
}

// Studio downloads Capture as a same-origin blob. Use the normal staged save
// dialog, restricted to Studio's timestamped PNGs, never arbitrary guest files.
function allowBlobExport(name: string, mime: string) {
  return mime === "image/png" && /^[^/\\\p{Cc}\p{Bidi_Control}]+-\d+-\d{3}s\.png$/u.test(name);
}

function studioGuest(storage: string) {
  return { storage, headers: {}, allowBlobExport };
}

export function createHyperFrames(root: string, options?: CreateHyperFramesOptions) {
  return createAppTab({
    id: "hyperframes",
    start: async (signal) => {
      const server = await startStudio(root, signal);
      try {
        const edition = await options?.activeFrontendDist?.();
        // Keep the stock session inside Chromium's writable profile and separate from editions.
        const stock = () => ({
          ...server,
          guest: studioGuest(NodePath.join(Electron.app.getPath("sessionData"), "HyperFrames")),
        });
        if (!edition) return stock();
        signal.throwIfAborted();
        // Draft code runs in a disposable session, away from the saved app.
        const storage = NodePath.join(root, "web");
        if (!edition.preview) await NodeFSP.mkdir(storage, { recursive: true, mode: 0o700 });
        const gateway = await (
          edition.preview
            ? startHyperFramesGateway(edition.dir, server.origin)
            : bindAppGateway(root, (port) =>
                startHyperFramesGateway(edition.dir, server.origin, port),
              )
        ).catch((error) => {
          if (edition.preview) throw error;
          options?.onFallback?.();
          return undefined;
        });
        if (!gateway) return stock();
        if (signal.aborted) {
          await gateway.close();
          signal.throwIfAborted();
        }
        return {
          ...(edition.preview ? {} : { guest: studioGuest(storage) }),
          origin: gateway.origin,
          url: gateway.url,
          version: edition.version ?? server.version,
          exited: server.exited,
          stop: async () => {
            await Promise.allSettled([gateway.close(), server.stop()]);
          },
        };
      } catch (error) {
        await server.stop();
        throw error;
      }
    },
    remove: () => NodeFSP.rm(NodePath.join(root, "runtime"), { recursive: true, force: true }),
  });
}
