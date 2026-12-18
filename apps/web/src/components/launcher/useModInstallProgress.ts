import { useRouter } from "@tanstack/react-router";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { openModChat } from "./modAppChat";
import { resolveModInstallThread, useModInstallThread } from "./modInstallProgress";

export function useModInstallProgress(appId: string, modId: string) {
  const router = useRouter();
  const thread = useModInstallThread(appId, modId);
  if (!thread || thread.environmentId !== readPrimaryEnvironmentId()) return;
  return async () => {
    const location = router.state.location;
    if (
      (await resolveModInstallThread(appId, modId)) === thread &&
      router.state.location === location
    )
      await openModChat(router, thread, { progressFor: appId });
  };
}
