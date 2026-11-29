import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { useComputerUseState } from "../../../state/computerUse";
import {
  computerUseHostReadiness,
  type ComputerUsePermissionRow,
} from "../../computer-use/computerUsePresentation";

/**
 * What the host Mac reports about its computer-use permissions. Read-only: macOS grants them on
 * the Mac itself, in the desktop app's setup, never from a remote client.
 */
export function ComputerUsePermissionsRow(props: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const state = useComputerUseState(props.environmentId, true);
  if (state.data === null) return null;
  const readiness = computerUseHostReadiness(state.data.status);
  const permissionLabel = (permission: ComputerUsePermissionRow) =>
    permission === "accessibility" ? gt("Accessibility") : gt("Screen Recording");
  const detail =
    readiness.kind === "ready"
      ? gt("Permissions granted")
      : readiness.kind === "needs-permissions"
        ? gt("Allow {permissions} on the Mac", {
            permissions: readiness.missing.map(permissionLabel).join(", "),
          })
        : readiness.kind === "unavailable"
          ? gt("Computer use isn’t working on this Mac. Reinstall the desktop app.")
          : gt("This host can’t run computer use");
  return (
    <View className="bg-grouped-card" accessible accessibilityLabel={detail}>
      <ListRowLayout
        icon={readiness.kind === "ready" ? "checkmark.circle" : "exclamationmark.shield"}
        label={gt("Mac permissions")}
        description={detail}
      />
    </View>
  );
}
