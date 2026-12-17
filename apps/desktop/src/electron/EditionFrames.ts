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
function* editionFrames<C extends Contents>(contents: ReadonlyArray<C>, id: string) {
  const host = `${id}.artcraft.invalid`;
  for (const item of contents) {
    if (item.isDestroyed()) continue;
    for (const frame of item.mainFrame.framesInSubtree)
      if (URL.parse(frame.url)?.host === host) yield { item, frame };
  }
}

// Reloads each frame showing this editor at its current address, so its route and its
// own storage carry over to the other edition. The surrounding app and chat stay as they are.
// `only` limits it to frames by window and frame token. Returns the frames that reloaded,
// and whether one refused, so the switch is not reported as done.
export function reloadEditionFrames(
  contents: ReadonlyArray<Contents>,
  id: string,
  only?: ReadonlySet<string>,
) {
  const reloaded = new Set<string>();
  let refused = false;
  for (const { item, frame } of editionFrames(contents, id)) {
    const key = `${item.id}\n${frame.frameToken}`;
    if (only && !only.has(key)) continue;
    if (frame.reload()) reloaded.add(key);
    else refused = true;
  }
  return { reloaded, refused };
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

type Commit = (flip: () => void) => void | Promise<void>;

// Asks FigCraft in the window that asked, by a sync it must answer, whether every document is saved.
const FIGCRAFT_SAVED = `new Promise((resolve) => {
  const pending = [];
  window.dispatchEvent(new CustomEvent("agent-native:figcraft-saved", { detail: { pending } }));
  Promise.all(pending).then((all) => resolve(all.length === 1 && all[0] === true), () => resolve(false));
})`;

/** True only when FigCraft in `contents` answers within a second that nothing is unsaved. */
export async function figcraftSaved(contents: {
  isDestroyed(): boolean;
  executeJavaScript(code: string): Promise<unknown>;
}) {
  if (contents.isDestroyed()) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // @effect-diagnostics-next-line globalTimers:off -- Bounds a guest page reply outside any fiber.
  const late = new Promise<false>((resolve) => (timer = setTimeout(resolve, 1000, false)));
  const answer = contents.executeJavaScript(FIGCRAFT_SAVED).then(
    (saved) => saved === true,
    () => false,
  );
  return await Promise.race([answer, late]).finally(() => clearTimeout(timer));
}

/** Longest after the main process gets a switch that it may still happen; renderers thaw at 30 s. */
export const SWITCH_LIMIT_MS = 25_000;

// @effect-diagnostics-next-line globalDate:off -- Compared with the renderer's epoch deadline outside any fiber.
const now = () => Date.now();

// Switches the renderer gave up on. Kept even when the switch has not arrived yet, so a cancel
// that overtakes its switch still stops it.
const cancelled = new Set<string>();
export function cancelEditionSwitch(switchId: string | undefined) {
  if (!switchId) return { cancelled: false };
  cancelled.add(switchId);
  for (const old of cancelled) {
    if (cancelled.size <= 64) break;
    cancelled.delete(old);
  }
  return { cancelled: true };
}

/** Tells the other windows showing `id` to hold their views still, or to let them go. */
export type EditionNotice = (
  event: "freeze" | "thaw",
  detail: { readonly id: string; readonly switchId: string; readonly switched?: boolean },
) => Promise<void>;

/**
 * Tells each other window showing `id` (not `here`) about a switch: on "freeze" it holds its
 * views still, on "thaw" it lets them go. Each window gets a second to take it.
 */
export function editionNotice(
  contents: () => ReadonlyArray<Contents & { executeJavaScript(code: string): Promise<unknown> }>,
  id: string,
  here?: number,
): EditionNotice {
  return async (event, detail) => {
    const windows = new Set(
      [...editionFrames(contents(), id)].map(({ item }) => item).filter(({ id }) => id !== here),
    );
    const code = `window.dispatchEvent(new CustomEvent(${JSON.stringify(`agent-native:edition-${event}`)}, { detail: ${JSON.stringify(detail)} }))`;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // @effect-diagnostics-next-line globalTimers:off -- Bounds guest page replies outside any fiber.
    const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, 1000)));
    const told = Promise.all(
      [...windows].map((item) => item.executeJavaScript(code).then(undefined, () => undefined)),
    ).then(() => undefined);
    await Promise.race([told, late]).finally(() => clearTimeout(timer));
  };
}

/**
 * Switches `id` and reloads its frames; `handle` calls `commit` at the moment it would flip.
 * Agreed or guarded switches flip only if the frames still match `frames` (FigCraft without
 * confirmation also needs `clean`). A cancelled switch, or one past `expiresAt` (at most
 * SWITCH_LIMIT_MS after arrival), flips and reloads nothing and answers `expired`.
 */
export async function switchEdition(
  request: {
    readonly id: string;
    readonly enabled?: boolean | undefined;
    readonly frames?: string | undefined;
    readonly consented?: boolean | undefined;
    readonly switchId?: string | undefined;
    readonly expiresAt?: number | undefined;
  },
  contents: () => ReadonlyArray<Contents>,
  handle: (enabled: boolean, commit: Commit) => Promise<unknown>,
  status: () => Promise<unknown>,
  clean: () => Promise<boolean>,
  notice?: EditionNotice,
) {
  const { id, frames, switchId } = request;
  const enabled = request.enabled === true;
  const guarded = frames !== undefined || id === "figcraft" || id === "photocraft";
  const vouched = id === "figcraft" && request.consented !== true;
  const deadline = Math.min(request.expiresAt ?? Infinity, now() + SWITCH_LIMIT_MS);
  const stale = () =>
    guarded && ((switchId !== undefined && cancelled.has(switchId)) || !(now() < deadline));
  let reloaded = undefined as ReturnType<typeof reloadEditionFrames> | undefined;
  let unsaved = false as boolean;
  let expired = stale();
  if (expired) return { ...((await status()) as object), expired: true };
  const told = notice && switchId !== undefined ? { id, switchId } : undefined;
  if (told) await notice!("freeze", told);
  try {
    const reply = await handle(enabled, async (flip) => {
      // Still inside the serialized work: an edit made while this queued keeps its frame unless
      // FigCraft now answers saved. Nothing awaits between the checks below and the reload.
      if (vouched && editionScope(contents(), id).views > 0 && !(await clean())) {
        unsaved = true;
        return;
      }
      // Past its time the renderer may have let its views take input again: fail closed.
      if (stale()) {
        expired = true;
        return;
      }
      if (guarded && editionScope(contents(), id).key !== frames) return;
      flip();
      reloaded = reloadEditionFrames(contents(), id);
    });
    if (reloaded === undefined) {
      if (expired) return { ...((await status()) as object), expired: true };
      return unsaved ? { ...((await status()) as object), unsaved: true } : await status();
    }
    return await settle(reloaded, reply);
  } finally {
    if (told) await notice!("thaw", { ...told, switched: reloaded?.refused === false });
  }

  async function settle(done: ReturnType<typeof reloadEditionFrames>, reply: unknown) {
    if (done.refused) {
      // Put the selection back and reload only the frames that took the switch. A frame that
      // opened or was replaced while this waited was never agreed to, so it is left alone.
      const took = done.reloaded;
      await handle(!enabled, (flip) => {
        flip();
        reloadEditionFrames(contents(), id, took);
      });
      throw new Error("Could not switch versions.");
    }
    return reply;
  }
}
