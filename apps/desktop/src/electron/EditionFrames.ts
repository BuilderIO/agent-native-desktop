// @effect-diagnostics nodeBuiltinImport:off -- Hashes the open frames into a short key the renderer echoes back.
import * as NodeCrypto from "node:crypto";

type Contents = {
  readonly id: number;
  isDestroyed(): boolean;
  readonly mainFrame: {
    readonly framesInSubtree: ReadonlyArray<{
      readonly url: string;
      readonly frameToken: string;
      reload(): boolean;
    }>;
  };
};

// Every frame on this editor's host in every window: hidden tabs and photo copies included.
function* editionFrames(contents: ReadonlyArray<Contents>, id: string) {
  const host = `${id}.artcraft.invalid`;
  for (const item of contents) {
    if (item.isDestroyed()) continue;
    for (const frame of item.mainFrame.framesInSubtree)
      if (URL.parse(frame.url)?.host === host) yield { item, frame };
  }
}

// Reloads each frame showing this editor at its current address, so its route and its
// own storage carry over to the other edition. The surrounding app and chat stay as they are.
// Returns false when a frame refused to reload, so the switch is not reported as done.
export function reloadEditionFrames(contents: ReadonlyArray<Contents>, id: string) {
  let reloaded = true;
  for (const { frame } of editionFrames(contents, id)) if (!frame.reload()) reloaded = false;
  return reloaded;
}

/**
 * The frames a switch would reload: how many, how many sit outside the asking window `here`,
 * and a key that changes whenever one of them opens, closes or navigates.
 */
export function editionScope(contents: ReadonlyArray<Contents>, id: string, here?: number) {
  const frames = [...editionFrames(contents, id)];
  return {
    views: frames.length,
    elsewhere: frames.filter(({ item }) => item.id !== here).length,
    key: NodeCrypto.createHash("sha256")
      .update(
        frames
          .map(({ item, frame }) => `${item.id}\n${frame.frameToken}\n${frame.url}`)
          .sort()
          .join("\n\n"),
      )
      .digest("hex"),
  };
}

type Commit = (flip: () => void) => void;

/**
 * Switches `id` and reloads its frames. `handle` must call `commit` with the flip at the moment it
 * would flip. Agreed or guarded switches flip only if the frames match `frames` right then;
 * otherwise nothing flips or reloads and `status` answers, so the menu asks again.
 */
export async function switchEdition(
  request: {
    readonly id: string;
    readonly enabled?: boolean | undefined;
    readonly frames?: string | undefined;
  },
  contents: () => ReadonlyArray<Contents>,
  handle: (enabled: boolean, commit: Commit) => Promise<unknown>,
  status: () => Promise<unknown>,
) {
  const { id, frames } = request;
  const enabled = request.enabled === true;
  const guarded = frames !== undefined || id === "figcraft" || id === "photocraft";
  let reloaded = undefined as boolean | undefined;
  const reply = await handle(enabled, (flip) => {
    if (guarded && editionScope(contents(), id).key !== frames) return;
    flip();
    reloaded = reloadEditionFrames(contents(), id);
  });
  if (reloaded === undefined) return await status();
  if (!reloaded) {
    // Put the open page and the selection back in step before reporting the failure.
    await handle(!enabled, (flip) => {
      flip();
      reloadEditionFrames(contents(), id);
    });
    throw new Error("Could not switch versions.");
  }
  return reply;
}
