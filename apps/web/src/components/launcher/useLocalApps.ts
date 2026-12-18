import { useEffect, useRef, useState } from "react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { readLocalApps, type LocalApp } from "./library";
import { hasSource, source } from "./sourceClient";

export function useLocalApps(active: string | null = null) {
  const [projects, setProjects] = useState<LocalApp[] | null>(hasSource ? null : []);
  const [localIssue, setLocalIssue] = useState(false);
  const localRead = useRef(0);
  const refreshLocalApps = useStableCallback(() => {
    const request = ++localRead.current;
    void readLocalApps().then(
      (apps) => {
        if (localRead.current !== request) return;
        setProjects(apps);
        setLocalIssue(false);
      },
      () => {
        if (localRead.current === request) setLocalIssue(true);
      },
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The desktop library is authoritative after edits and restarts.
  useEffect(() => {
    if (!hasSource || active) return;
    refreshLocalApps();
    window.addEventListener("focus", refreshLocalApps);
    window.addEventListener("an-mod-changed", refreshLocalApps);
    return () => {
      window.removeEventListener("focus", refreshLocalApps);
      window.removeEventListener("an-mod-changed", refreshLocalApps);
      localRead.current++;
    };
  }, [active, refreshLocalApps]);
  return { projects, refreshLocalApps, localIssue };
}

export async function removeCliMods(id: string, ids: readonly string[]) {
  try {
    return (await source({ action: "cliRemoveMod", id, ids })).applied === true;
  } finally {
    window.dispatchEvent(new Event("an-mod-changed"));
  }
}
