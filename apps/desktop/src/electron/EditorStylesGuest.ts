// This function is serialized into the packaged editor and cannot reference module bindings.
function installStyles(origin: string) {
  if (window.parent === window) return;
  const channel = "artcraft:styles";
  let pending: string | undefined;
  let style: HTMLStyleElement | undefined;

  window.addEventListener("message", (event) => {
    if (
      event.origin !== origin ||
      event.source !== window.parent ||
      event.data?.channel !== channel
    )
      return;
    const { action, id, css } = event.data;
    if (typeof id !== "string" || !id) return;
    if (action === "hello") {
      pending = id;
      window.parent.postMessage({ channel, action: "ready", id }, origin);
      return;
    }
    if (action !== "apply" || id !== pending || typeof css !== "string") return;
    pending = undefined;
    try {
      if (css) {
        style ??= document.createElement("style");
        style.textContent = css;
        if (!style.isConnected) document.head.append(style);
        if (!style.sheet) throw new Error("Stylesheet unavailable");
      } else {
        style?.remove();
        style = undefined;
      }
    } catch {
      window.parent.postMessage({ channel, action: "error", id }, origin);
      return;
    }
    window.parent.postMessage({ channel, action: "ack", id }, origin);
  });
}

export function editorStylesScript(origin: string): string {
  const target = JSON.stringify(origin).replaceAll("<", "\\u003c");
  return `<script>(${installStyles.toString()})(${target});</script>`;
}
