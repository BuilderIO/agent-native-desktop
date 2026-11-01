// Records interaction types and safe element descriptors, never input values.
(() => {
  const state = globalThis as typeof globalThis & { __clipsRecorderInstalled?: boolean };
  if (state.__clipsRecorderInstalled) return;
  state.__clipsRecorderInstalled = true;
  let active = false;
  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === "CLIPS_RECORDING_STATE") {
      active = message.active === true;
      if (active) report("navigation");
    }
  });
  chrome.runtime
    .sendMessage({ type: "CLIPS_RECORDING_STATUS" })
    .then((result) => {
      active = result?.active === true;
      if (active) report("navigation");
    })
    .catch(() => {});
  function report(kind: string, target?: EventTarget | null) {
    if (!active) return;
    const element =
      target instanceof Element
        ? target.closest("button,a,input,textarea,select,[role=button]")
        : null;
    const tag = element?.tagName.toLowerCase();
    try {
      chrome.runtime
        .sendMessage({
          type: "CLIPS_INTERACTION",
          kind,
          ...(tag ? { target: tag } : {}),
          time: Date.now(),
        })
        .catch(() => {});
    } catch {
      /* extension unloaded */
    }
  }
  document.addEventListener("click", (event) => report("click", event.target), true);
  document.addEventListener("input", (event) => report("input", event.target), true);
  window.addEventListener("popstate", () => report("navigation"));
})();
