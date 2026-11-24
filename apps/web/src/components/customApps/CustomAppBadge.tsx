import { IconPencilBolt } from "@tabler/icons-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEnvironmentQuery } from "~/state/query";
import { isCustomAppActive } from "./customApp.logic";
import { customAppsState } from "./customAppsState";

export function CustomAppBadge({
  environmentId,
  appId,
}: {
  environmentId: EnvironmentId;
  appId: string;
}) {
  const gt = useGT();
  const state = useEnvironmentQuery(customAppsState({ environmentId, input: {} }));
  if (!isCustomAppActive(state.data?.apps[appId])) return null;
  return (
    <IconPencilBolt
      aria-label={gt("Using my version")}
      role="img"
      data-custom-app-badge={appId}
      className="size-3.5 shrink-0 text-sidebar-muted-foreground group-focus-within/app-row:opacity-0 group-hover/app-row:opacity-0"
    />
  );
}
