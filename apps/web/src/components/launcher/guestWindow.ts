import { source } from "./sourceClient";

const preference = "launcher.code-server.separate";

export function prefersSeparateWindow(id: string | undefined) {
  if (id !== "code-server") return false;
  try {
    return localStorage.getItem(preference) === "true";
  } catch {
    return false;
  }
}

export async function changeGuestWindow(id: "code-server" | "t3", action: "pop" | "dock") {
  if (id === "t3") return source({ action });
  await source({ action, id });
  // Only explicit layout choices change the next launch. Closing the window
  // returns the live editor to the pane for the remainder of this session.
  try {
    if (action === "pop") localStorage.setItem(preference, "true");
    else localStorage.removeItem(preference);
  } catch {
    // The current window still works when the profile cannot save preferences.
  }
}
