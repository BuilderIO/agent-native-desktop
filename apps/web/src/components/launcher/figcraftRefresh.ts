import { editorSourceById } from "@agent-native/shell/editorSources";
import { hasPendingGets } from "./reviewedGetQueue";
import { source } from "./sourceClient";

const app = "figcraft";

export function isClassicTools(pending: ReadonlySet<string> | undefined) {
  const digest = editorSourceById(app)?.reviewedPatchSha256;
  return !!digest && pending?.size === 1 && pending.has(app + ":" + digest);
}

// Both probes return a boolean only. No document, clipboard or history leaves
// either frame. A missing bridge, timeout or unknown state keeps the old guest.
function probe(
  frame: HTMLIFrameElement,
  action: "probe-stock" | "probe-classic",
  signal: AbortSignal,
) {
  const origin = window.location.protocol + "//figcraft.artcraft.invalid";
  if (
    signal.aborted ||
    !frame.isConnected ||
    !frame.contentWindow ||
    frame.src !== origin + "/?control"
  )
    return false;
  const guest = frame.contentWindow;
  return new Promise<boolean>((resolve) => {
    const { port1, port2 } = new MessageChannel();
    const cancel = () => finish(false);
    function finish(ok: boolean) {
      port1.close();
      signal.removeEventListener("abort", cancel);
      resolve(ok);
    }
    signal.addEventListener("abort", cancel, { once: true });
    port1.onmessage = ({ data }) =>
      finish(data === true && frame.isConnected && guest === frame.contentWindow);
    guest.postMessage({ channel: "figcraft:tabs", action }, origin, [port2]);
  });
}

export async function refreshFigcraft(
  original: HTMLIFrameElement,
  stage: () => Promise<HTMLIFrameElement | null>,
  activate: (version: string) => void,
  signal: AbortSignal,
) {
  const current = () => !signal.aborted && !hasPendingGets(app) && original.isConnected;
  const committed = async () => {
    const status = await source({ action: "editorStatus", id: app });
    if (
      !current() ||
      status.editionUrl !== window.location.protocol + "//figcraft.artcraft.invalid/" ||
      !status.saved ||
      status.preview ||
      status.previewing ||
      status.building ||
      status.updatePending
    )
      return;
    const version = status.activeVersion ?? status.version;
    return version === editorSourceById(app)?.version ? version : undefined;
  };
  const version = await committed();
  if (!version || !(await probe(original, "probe-stock", signal)) || !current()) return;
  const candidate = await stage();
  if (!candidate || !(await probe(candidate, "probe-classic", signal)) || !current()) return;
  if ((await committed()) !== version || !candidate.isConnected) return;
  // A change while WASM was loading must win. Guard the final input boundary
  // for just the last inspection and restore it on every refusal.
  original.inert = true;
  try {
    if ((await probe(original, "probe-stock", signal)) && current() && candidate.isConnected)
      activate(version);
  } finally {
    original.inert = false;
  }
}
