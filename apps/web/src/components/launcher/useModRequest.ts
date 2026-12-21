import { useEffect, useEffectEvent } from "react";
import { takeModRequest, useLibrary } from "./library";

export function useModRequest(
  id: string,
  edit: (idea?: import("./useSourceChat").SetupSubmission) => Promise<void>,
) {
  const { active, composeMod, setupSubmission } = useLibrary();
  const start = useEffectEvent(async () => {
    const finish = takeModRequest(id);
    if (finish) await edit(setupSubmission).finally(finish);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The Store request outlives its menu and must reach the mounted editor exactly once.
  useEffect(() => {
    if (active === id && composeMod === "requested") void start();
  }, [active, id, composeMod]);
}
