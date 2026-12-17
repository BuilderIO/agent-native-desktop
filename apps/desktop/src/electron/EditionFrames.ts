// Reloads each frame showing this editor at its current address, so its route and its
// own storage carry over to the other edition. The surrounding app and chat stay as they are.
// Returns false when a frame refused to reload, so the switch is not reported as done.
export function reloadEditionFrames(
  contents: ReadonlyArray<{
    isDestroyed(): boolean;
    readonly mainFrame: {
      readonly framesInSubtree: ReadonlyArray<{ url: string; reload(): boolean }>;
    };
  }>,
  id: string,
) {
  const host = `${id}.artcraft.invalid`;
  let reloaded = true;
  for (const item of contents) {
    if (item.isDestroyed()) continue;
    for (const frame of item.mainFrame.framesInSubtree)
      if (URL.parse(frame.url)?.host === host && !frame.reload()) reloaded = false;
  }
  return reloaded;
}
