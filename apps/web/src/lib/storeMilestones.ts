// Session-local User Timing entries for the desktop setup walkthrough.
// No identifiers, app names, content, persistent storage or network calls.
export function markStoreStep(
  step:
    | "setup"
    | "ai-connected"
    | "explore"
    | "app-opened"
    | "selection-applied"
    | "customization-kept"
    | "signed-in-session",
) {
  const name = "store:" + step;
  if (
    typeof performance.getEntriesByName === "function" &&
    !performance.getEntriesByName(name, "mark").length
  )
    performance.mark(name);
}
