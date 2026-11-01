import { parseInventory, sessionValid, type App } from "../../protocol/bridge";
import { STATE_KEY, type State } from "./host";

declare const chrome: any;
export async function readState(): Promise<State | null> {
  const state = (await chrome.storage.session.get(STATE_KEY))[STATE_KEY] as State | undefined;
  if (!state || !sessionValid(state.session, state.context)) return null;
  // Stored app URLs were already validated; reconstruct descriptors to validate storage again.
  const inventory =
    state.inventory &&
    Array.isArray(state.inventory.apps) &&
    parseInventory(
      {
        context: state.inventory.context,
        apps: state.inventory.apps.map((a) => ({
          id: a.id,
          name: a.name,
          path: a.url.startsWith(state.context.authority + "/")
            ? a.url.slice(state.context.authority.length)
            : "",
          firstParty: true,
          capabilities: a.capabilities,
        })),
      },
      state.context,
    );
  return { ...state, inventory: inventory || null };
}
export function frame(app: App): HTMLIFrameElement {
  const f = document.createElement("iframe");
  f.src = app.url;
  f.title = app.name;
  f.setAttribute("sandbox", "allow-scripts allow-forms allow-same-origin");
  if (app.capabilities.includes("clipboard-write")) f.allow = "clipboard-write";
  return f;
}
