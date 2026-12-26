import type { PhoneRequest } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { View } from "react-native";
import { Sheet } from "../../components/ui/Sheet";
import { Button } from "../../components/ui/Button";
import { AppText as Text } from "../../components/ui/AppText";
export function PhoneChangeSheet({
  request,
  app,
  mac,
  sending,
  offline,
  confirm,
  cancel,
}: {
  request: PhoneRequest;
  app: string;
  mac: string;
  sending: boolean;
  offline?: boolean;
  confirm: () => void;
  cancel: () => void;
}) {
  const gt = useGT();
  const { mod, setup } = request;
  if (request.state !== "needs_setup" || !setup) return null;
  return (
    <Sheet
      title={mod ? gt`${{ app }} on ${{ mac }}` : gt`Set up ${{ app }} on ${{ mac }}?`}
      onClose={cancel}
      dismissDisabled={sending}
    >
      <View className="gap-4 px-5 pb-12 pt-4">
        {mod ? (
          <View className="gap-2">
            <Text className="font-t3-bold text-foreground">{mod.name}</Text>
            <Text className="text-sm text-foreground">{mod.description}</Text>
            <Text className="text-xs text-foreground-muted">{gt`No new access`}</Text>
          </View>
        ) : null}
        {!mod || setup.dependencies ? (
          <Text className="text-sm text-foreground">
            {setup.tools.length
              ? gt`Download ${{ tools: setup.tools.join(", ") }} (${{ size: Math.ceil(setup.downloadBytes / 1e6) }} MB).`
              : gt`Install the tools for editing.`}
          </Text>
        ) : null}
        <Button
          tone="primary"
          label={mod ? (mod.installed ? gt`Undo on Mac` : gt`Apply on Mac`) : gt`Set up`}
          disabled={offline || sending}
          onPress={confirm}
        />
        <Button tone="secondary" label={gt`Cancel`} disabled={sending} onPress={cancel} />
      </View>
    </Sheet>
  );
}
