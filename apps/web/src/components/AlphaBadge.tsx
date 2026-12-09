import { useEnvironmentStageLabel } from "./SidebarStageBackdrop";
import { Badge } from "./ui/badge";

/** Dev and Nightly builds are already marked by the sidebar's environment identification. */
export function AlphaBadge() {
  const stageLabel = useEnvironmentStageLabel();
  if (stageLabel !== "Alpha") return null;
  return (
    <Badge size="sm" variant="secondary">
      {stageLabel}
    </Badge>
  );
}
