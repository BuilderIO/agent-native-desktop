// oxlint-disable effecttsgo/node-builtin-import -- Hashes the open frames into a short key the renderer echoes back.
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
  // oxlint-disable-next-line effecttsgo/global-timers -- Bounds a guest page reply outside any fiber.
  const late = new Promise<false>((resolve) => (timer = setTimeout(resolve, 1000, false)));
  const answer = contents.executeJavaScript(FIGCRAFT_SAVED).then(
    (saved) => saved === true,
    () => false,
  );
  return await Promise.race([answer, late]).finally(() => clearTimeout(timer));
}

/** Longest after the main process gets a switch that it may still happen; renderers thaw at 30 s. */
export const SWITCH_LIMIT_MS = 25_000;

// oxlint-disable-next-line effecttsgo/global-date -- Compared with the renderer's epoch deadline outside any fiber.
const now = () => Date.now();

// Switches the renderer gave up on. Kept even when the switch has not arrived yet, so a cancel
// that overtakes its switch still stops it.
const cancelled = new Set<string>();

// Switches whose views in other windows are held still, by switchId: which windows took the hold.
type Hold = {
  readonly id: string;
  readonly here: number | undefined;
  readonly windows: ReadonlySet<number>;
  readonly notice: EditionNotice;
};
const holds = new Map<string, Hold>();

function remember<T>(items: Set<T> | Map<T, unknown>) {
  for (const old of items.keys()) {
    if (items.size <= 64) break;
    items.delete(old);
  }
}

// Lets the other windows go and forgets the hold. Safe to call more than once.
async function letGo(switchId: string, switched: boolean) {
  const hold = holds.get(switchId);
  if (!hold) return;
  holds.delete(switchId);
  await hold.notice("thaw", { id: hold.id, switchId, switched }, hold.windows);
}

export async function cancelEditionSwitch(switchId: string | undefined) {
  if (!switchId) return { cancelled: false };
  cancelled.add(switchId);
  remember(cancelled);
  await letGo(switchId, false);
  return { cancelled: true };
}

/**
 * Tells the other windows showing `id`, and those in `also`, to hold their views still or to let
 * them go. Resolves the windows that answered they hold them.
 */
export type EditionNotice = (
  event: "freeze" | "thaw",
  detail: { readonly id: string; readonly switchId: string; readonly switched?: boolean },
  also?: ReadonlySet<number>,
) => Promise<ReadonlySet<number>>;

// The other windows that show `id`: each must hold its views before a switch may reload them.
function elsewhere(contents: ReadonlyArray<Contents>, id: string, here: number | undefined) {
  return new Set(
    [...editionFrames(contents, id)].map(({ item }) => item.id).filter((w) => w !== here),
  );
}

/**
 * Tells each other window showing `id` (not `here`) about a switch. Only a window whose page
 * answers within a second that it holds its views counts; one that answers later is let go.
 */
export function editionNotice(
  contents: () => ReadonlyArray<Contents & { executeJavaScript(code: string): Promise<unknown> }>,
  id: string,
  here?: number,
): EditionNotice {
  const tell = (event: string, detail: object) =>
    `(() => { const detail = ${JSON.stringify(detail)}; window.dispatchEvent(new CustomEvent(${JSON.stringify(`agent-native:edition-${event}`)}, { detail })); return detail.held === true; })()`;
  return async (event, detail, also) => {
    const all = contents();
    const showing = elsewhere(all, id, here);
    const windows = all.filter(
      (item) =>
        !item.isDestroyed() && item.id !== here && (showing.has(item.id) || also?.has(item.id)),
    );
    const held = new Set<number>();
    let over = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // oxlint-disable-next-line effecttsgo/global-timers -- Bounds guest page replies outside any fiber.
    const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, 1000)));
    const told = Promise.all(
      windows.map((item) =>
        item.executeJavaScript(tell(event, detail)).then(
          (answer) => {
            if (answer !== true || event !== "freeze") return;
            if (!over) held.add(item.id);
            // Too late to count: the switch went on without it, so let its views go.
            else
              void item
                .executeJavaScript(tell("thaw", { ...detail, switched: false }))
                .catch(() => {});
          },
          () => undefined,
        ),
      ),
    );
    await Promise.race([told, late]).finally(() => clearTimeout(timer));
    over = true;
    return held;
  };
}

/**
 * Before the user is asked, holds the views of `id` still in every other window showing it.
 * True only once each of them answered that it holds; otherwise lets all of them go again.
 */
export async function holdEdition(
  request: {
    readonly id: string;
    readonly switchId?: string | undefined;
    readonly expiresAt?: number | undefined;
  },
  contents: () => ReadonlyArray<Contents>,
  notice: EditionNotice,
  here?: number,
) {
  const { id, switchId } = request;
  if (switchId === undefined || holds.has(switchId)) return false;
  const deadline = Math.min(request.expiresAt ?? Infinity, now() + SWITCH_LIMIT_MS);
  const stale = () => cancelled.has(switchId) || !(now() < deadline);
  if (stale()) return false;
  const detail = { id, switchId };
  const held = await notice("freeze", detail);
  const every = [...elsewhere(contents(), id, here)].every((window) => held.has(window));
  if (!every || stale()) {
    await notice("thaw", { ...detail, switched: false }, held);
    return false;
  }
  holds.set(switchId, { id, here, windows: held, notice });
  remember(holds);
  return true;
}

/**
 * Switches `id` and reloads its frames; `handle` calls `commit` at the moment it would flip.
 * Agreed or guarded switches flip only if the frames still match `frames` (FigCraft without
 * confirmation also needs `clean`). A guarded switch needs `holdEdition` to hold every other
 * window's views first. One cancelled, not held, or past `expiresAt` answers `expired`.
 */
// Flushes FigCraft's IndexedDB session snapshot before reloading its frame for an edition switch.
const FIGCRAFT_FLUSH_SESSION = `new Promise((resolve) => {
  const pending = [];
  window.dispatchEvent(new CustomEvent("agent-native:figcraft-flush", { detail: { pending } }));
  Promise.all(pending).then(() => resolve(true), () => resolve(false));
})`;

async function flushFigcraftFrames(contents: ReadonlyArray<Contents>) {
  const frames = [...editionFrames(contents, "figcraft")];
  if (frames.length === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // oxlint-disable-next-line effecttsgo/global-timers -- Bounds guest session snapshot before edition reload.
  const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, 1000)));
  const flushed = Promise.all(
    frames.map(({ frame }) => {
      const exec = (frame as { executeJavaScript?: (code: string) => Promise<unknown> })
        .executeJavaScript;
      return exec ? exec.call(frame, FIGCRAFT_FLUSH_SESSION).catch(() => undefined) : undefined;
    }),
  );
  await Promise.race([flushed, late]).finally(() => clearTimeout(timer));
}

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
) {
  const { id, frames, switchId } = request;
  const enabled = request.enabled === true;
  const guarded = frames !== undefined || id === "figcraft" || id === "photocraft";
  const vouched = id === "figcraft" && request.consented !== true;
  const deadline = Math.min(request.expiresAt ?? Infinity, now() + SWITCH_LIMIT_MS);
  const hold = switchId === undefined ? undefined : holds.get(switchId);
  // Every other window showing the editor must still hold its views when they reload.
  const held = () =>
    hold?.id === id &&
    holds.get(switchId!) === hold &&
    [...elsewhere(contents(), id, hold.here)].every((window) => hold.windows.has(window));
  const stale = () =>
    guarded &&
    ((switchId !== undefined && cancelled.has(switchId)) || !(now() < deadline) || !held());
  let reloaded = undefined as ReturnType<typeof reloadEditionFrames> | undefined;
  let unsaved = false as boolean;
  let expired = stale();
  if (expired) {
    if (hold) await letGo(switchId!, false);
    return { ...((await status()) as object), expired: true };
  }
  try {
    const reply = await handle(enabled, async (flip) => {
      // Still inside the serialized work: an edit made while this queued keeps its frame unless
      // FigCraft now answers saved. Nothing awaits between the checks below and the reload.
      if (vouched && editionScope(contents(), id).views > 0 && !(await clean())) {
        unsaved = true;
        return;
      }
      if (id === "figcraft") await flushFigcraftFrames(contents());
      // Past its time, or with a view in another window not held, input may land: fail closed.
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
    if (hold) await letGo(switchId!, reloaded?.refused === false);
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
