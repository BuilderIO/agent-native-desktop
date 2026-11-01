import { readState } from "../../src/view";
declare const chrome: any;
void chrome.runtime.sendMessage({ op: "wake-native" }).catch(() => undefined);
const content = document.querySelector<HTMLElement>("#content")!;
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
async function render() {
  clearTimeout(expiryTimer);
  const state = await readState();
  content.replaceChildren();
  if (!state) {
    content.textContent = "Connect a workspace to use chat.";
    return;
  }
  const frame = document.createElement("iframe");
  frame.title = "Workspace chat";
  frame.src = state.session.chatUrl;
  frame.setAttribute("sandbox", "allow-scripts allow-forms allow-same-origin");
  content.append(frame);
  expiryTimer = setTimeout(() => void render(), Math.max(0, state.session.expiresAt - Date.now()));
}
await render();
chrome.storage.onChanged.addListener((changes: Record<string, unknown>, area: string) => {
  if (area === "session" && changes.workspaceState) void render();
});
