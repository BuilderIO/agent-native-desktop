import { hideWorkspaceApp } from "@agent-native/shell";
import { useNavigate } from "@tanstack/react-router";

import { setEditor } from "../components/launcher/library";

export function useNavigateToLauncher() {
  const navigate = useNavigate();
  return (hash: "store" | "mods" | "" = "") => {
    // Both native and web guests can cover the index itself. Keep unsaved pages cached.
    hideWorkspaceApp();
    setEditor(null);
    return navigate({ to: "/", search: {}, hash });
  };
}
