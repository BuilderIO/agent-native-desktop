// macOS reports no release for a key let go while Cmd is down, so an editor thinks S is still held
// after Cmd+S and takes the next Cmd+S for a repeat. eframe clears that when it sees Cmd released,
// but the save dialog that opens in between keeps that release from the page as well.
// This only ever sends the missing release, never a press.
function installKeyReleases() {
  if (!/mac/i.test(navigator.platform)) return;
  const held = new Map<string, KeyboardEvent>();
  // Released here while maybe still down: the page must not get the real release as a second one.
  const sent = new Set<string>();
  let sending = false;
  let last: KeyboardEvent | undefined;
  const release = (code: string, now?: KeyboardEvent | MouseEvent) => {
    const down = held.get(code);
    if (!down) return;
    held.delete(code);
    sent.add(code);
    const target = down.target instanceof Node && down.target.isConnected ? down.target : document;
    sending = true;
    target.dispatchEvent(
      new KeyboardEvent("keyup", {
        key: down.key,
        code,
        location: down.location,
        keyCode: down.keyCode,
        metaKey: now?.metaKey ?? false,
        shiftKey: now?.shiftKey ?? false,
        ctrlKey: now?.ctrlKey ?? false,
        altKey: now?.altKey ?? false,
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
    );
    sending = false;
  };
  const releaseAll = (now?: KeyboardEvent | MouseEvent) => {
    for (const code of held.keys()) release(code, now);
  };
  window.addEventListener(
    "keydown",
    (event) => {
      const { code } = event;
      last = event;
      if (event.repeat) {
        // Still down, so its own release can come again once Cmd is up.
        sent.delete(code);
        if (!event.metaKey) held.delete(code);
        return;
      }
      // A first press means the key came up in between, unseen.
      release(code, event);
      sent.delete(code);
      if (!event.metaKey) releaseAll(event);
      // macOS always reports these itself.
      else if (!/^(Meta|Shift|Control|Alt|CapsLock)$/.test(event.key)) held.set(code, event);
    },
    true,
  );
  window.addEventListener(
    "keyup",
    (event) => {
      if (sending) return;
      last = event;
      if (event.key === "Meta") {
        if (event.metaKey) return;
        // A key let go just after Cmd reports its own release, and one still held repeats.
        const now = [...held];
        // oxlint-disable-next-line effecttsgo/global-timers -- Runs in the editor page, where there is no Effect runtime.
        setTimeout(() => {
          for (const [code, down] of now) if (held.get(code) === down) release(code, last);
        }, 100);
      } else if (sent.delete(event.code)) event.stopImmediatePropagation();
      else held.delete(event.code);
    },
    true,
  );
  window.addEventListener("pointerdown", (event) => event.metaKey || releaseAll(event), true);
  window.addEventListener("blur", () => releaseAll());
  document.addEventListener("visibilitychange", () => document.hidden && releaseAll());
}

/** For the editors drawn with egui, which keep their own list of keys that are down. */
export function editorKeysScript(id: string) {
  return id.endsWith("craft") ? `<script>(${installKeyReleases.toString()})();</script>` : "";
}
