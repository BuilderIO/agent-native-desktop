import { hideWorkspaceApp } from "@agent-native/shell";
import { useNavigate } from "@tanstack/react-router";

import { setEditor } from "../components/launcher/library";

// Both native and web guests can cover the index itself. Keep unsaved pages cached.
export function prepareLauncherHome() {
  hideWorkspaceApp();
  setEditor(null);
}

export function useNavigateToLauncher() {
  const navigate = useNavigate();
  return (hash: "store" | "mods" | "" = "") => {
    prepareLauncherHome();
    return navigate({ to: "/", search: {}, hash });
  };
}
