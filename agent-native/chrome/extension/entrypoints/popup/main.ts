import { clipsSurface } from "../../src/surfaces/clips";
import { inventoryAppKey } from "../../../protocol/inventory";
import { frame, readState } from "../../src/view";
import { selectedApp, stickyKey } from "../../src/popover-state";
declare const chrome: any;
void chrome.runtime.sendMessage({ op: "wake-native" }).catch(() => undefined);
const content = document.querySelector<HTMLElement>("#content")!;
const back = document.querySelector<HTMLButtonElement>("#back")!;
const heading = document.querySelector<HTMLElement>("#heading")!;
let selected: string | null = null;
let key = "";
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
async function render() {
  clearTimeout(expiryTimer);
  const state = await readState();
  content.replaceChildren();
  back.hidden = true;
  heading.textContent = "Apps";
  if (!state) {
    content.textContent = "Connect a workspace to see your apps.";
    return;
  }
  expiryTimer = setTimeout(() => void render(), Math.max(0, state.session.expiresAt - Date.now()));
  const nextKey = stickyKey(state.context);
  if (key !== nextKey) {
    key = nextKey;
    selected = (await chrome.storage.local.get(key))[key] ?? null;
  }
  const apps = state.inventory?.apps ?? [];
  const app = selectedApp(apps, selected);
  if (app) {
    back.hidden = false;
    heading.textContent = app.name;
    content.append(frame(app));
    return;
  }
  if (!apps.length) {
    content.textContent = "No workspace apps are available.";
    return;
  }
  const grid = document.createElement("div");
  grid.className = "grid";
  for (const item of apps) {
    const button = document.createElement("button");
    button.className = "app";
    button.dataset.appKey = inventoryAppKey(state.context, item.id);
    button.textContent = item.name;
    button.onclick = async () => {
      selected = item.id;
      await chrome.storage.local.set({ [key]: selected });
      await render();
    };
    grid.append(button);
  }
  content.append(grid);
}
back.onclick = async () => {
  selected = null;
  await chrome.storage.local.remove(key);
  await render();
};
const state = await readState();
if (state) {
  key = stickyKey(state.context);
  selected = (await chrome.storage.local.get(key))[key] ?? null;
}
await render();
chrome.storage.onChanged.addListener((changes: Record<string, unknown>, area: string) => {
  if (area === "session" && changes.workspaceState) void render();
});

const record = document.createElement("button");
record.textContent = "Record tab";
record.onclick = async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url?.startsWith("http")) {
    record.textContent = "Open a web page to record";
    return;
  }
  await chrome.tabs.create({
    url: chrome.runtime.getURL(`${clipsSurface.entry}?tabId=${tab.id}`),
    active: true,
  });
};
document.querySelector("header")!.append(record);
