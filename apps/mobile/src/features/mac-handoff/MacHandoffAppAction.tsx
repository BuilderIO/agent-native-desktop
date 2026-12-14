import { T, useGT, Var } from "gt-react-native";
import { useState } from "react";
import { ScrollView, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { Menu } from "../../components/ui/Menu";
import { Notice } from "../../components/ui/Notice";
import { Sheet } from "../../components/ui/Sheet";
import { useMacHandoff, usePairedMacs } from "./macHandoffState";
import { isInstallableDesktopPackage } from "./pairedMacs";

export function MacHandoffAppAction(props: { readonly appId: string; readonly appName: string }) {
  const gt = useGT();
  const { selectedDestination } = usePairedMacs();
  const handoff = useMacHandoff(selectedDestination);
  const [confirmOpen, setConfirmOpen] = useState(false);

  if (!isInstallableDesktopPackage(props.appId)) return null;
  if (!selectedDestination || !selectedDestination.supportsHandoff) return null;

  const pkg = handoff.snapshot?.packages.find((item) => item.id === props.appId);
  const activeForApp =
    handoff.snapshot?.activeRequest?.targetKind === "app" &&
    handoff.snapshot.activeRequest.targetId === props.appId
      ? handoff.snapshot.activeRequest
      : undefined;
  const anyActive = handoff.snapshot?.activeRequest !== undefined;

  if (selectedDestination.availability === "offline") {
    return (
      <Button
        size="compact"
        tone="secondary"
        label={gt("Mac offline")}
        accessibilityLabel={gt("{mac} is offline for {name}", {
          mac: selectedDestination.name,
          name: props.appName,
        })}
        disabled
        onPress={() => {}}
      />
    );
  }

  if (selectedDestination.availability === "read_only") {
    return (
      <Button
        size="compact"
        tone="secondary"
        label={gt("Read-only")}
        accessibilityLabel={gt("Read-only access on {mac} for {name}", {
          mac: selectedDestination.name,
          name: props.appName,
        })}
        disabled
        onPress={() => {}}
      />
    );
  }

  const installedVersion = pkg?.installedVersion;
  const canRollback = pkg?.canRollback === true && !pkg.rollbackBlockedReason;

  return (
    <>
      {activeForApp ? (
        <Button
          size="compact"
          tone="secondary"
          label={
            activeForApp.stage === "awaiting_approval" ? gt("Approve on Mac") : gt("Installing…")
          }
          accessibilityLabel={gt("{name} status on {mac}", {
            name: props.appName,
            mac: selectedDestination.name,
          })}
          onPress={() => setConfirmOpen(true)}
        />
      ) : installedVersion ? (
        <Menu
          accessibilityLabel={gt("Mac options for {name}", { name: props.appName })}
          shouldOpenOnLongPress={false}
          actions={[
            {
              id: "install",
              title: gt("Update on {mac}", { mac: selectedDestination.name }),
              image: "arrow.down.circle",
              attributes: { disabled: anyActive || handoff.submitting },
            },
            ...(canRollback
              ? [
                  {
                    id: "rollback",
                    title: pkg.previousVersion
                      ? gt("Roll back to v{version}", { version: pkg.previousVersion })
                      : gt("Roll back on {mac}", { mac: selectedDestination.name }),
                    image: "arrow.uturn.backward",
                    attributes: { disabled: anyActive || handoff.submitting },
                  },
                ]
              : []),
          ]}
          onPressAction={({ nativeEvent }) => {
            if (nativeEvent.event === "install") {
              void handoff.requestAppInstall(props.appId);
            } else if (nativeEvent.event === "rollback") {
              void handoff.requestAppRollback(props.appId);
            }
          }}
        >
          <View className="flex-row items-center gap-1 rounded-full bg-subtle px-3 py-1.5">
            <SymbolView
              name="checkmark.circle.fill"
              size={13}
              tintColorClassName="accent-icon"
              type="monochrome"
            />
            <Text className="text-xs font-t3-medium text-foreground">
              <T>On Mac</T>
            </Text>
          </View>
        </Menu>
      ) : (
        <Button
          size="compact"
          tone="secondary"
          label={gt("Install on Mac")}
          accessibilityLabel={gt("Install {name} on {mac}", {
            name: props.appName,
            mac: selectedDestination.name,
          })}
          disabled={anyActive || handoff.submitting}
          onPress={() => setConfirmOpen(true)}
        />
      )}

      {confirmOpen ? (
        <Sheet
          title={gt("Install {name} on Mac", { name: props.appName })}
          dismissDisabled={handoff.submitting}
          onClose={() => setConfirmOpen(false)}
        >
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            contentContainerClassName="gap-4 px-5 pb-10 pt-4"
          >
            <View className="gap-1.5">
              <Text className="text-xs font-t3-bold uppercase text-foreground-muted">
                <T>
                  Destination: <Var>{selectedDestination.name}</Var>
                </T>
              </Text>
              <Text className="text-sm leading-normal text-foreground">
                <T>
                  Request the verified <Var>{props.appName}</Var> desktop package on{" "}
                  <Var>{selectedDestination.name}</Var>.
                </T>
              </Text>
              <Text className="text-sm leading-normal text-foreground-muted">
                <T>
                  Your Mac will show a confirmation prompt first. Nothing downloads or installs
                  until you approve it on <Var>{selectedDestination.name}</Var>.
                </T>
              </Text>
            </View>

            {pkg?.catalogVersion ? (
              <View className="rounded-2xl border border-border bg-card px-4 py-3">
                <Text className="text-xs text-foreground-muted">
                  <T>
                    Verified catalog release: v<Var>{pkg.catalogVersion}</Var>
                  </T>
                </Text>
              </View>
            ) : null}

            {activeForApp ? (
              <View className="flex-row items-center gap-3 rounded-2xl border border-border bg-subtle p-3.5">
                <AppActivityIndicator size="small" />
                <Text className="min-w-0 flex-1 text-sm text-foreground">
                  {activeForApp.message ??
                    gt("Waiting for approval on {mac}…", { mac: selectedDestination.name })}
                </Text>
              </View>
            ) : null}

            {handoff.commandError ? (
              <Notice
                tone="danger"
                icon="exclamationmark.triangle"
                message={handoff.commandError}
                onDismiss={handoff.clearCommandError}
              />
            ) : null}

            <View className="flex-row justify-end gap-2 pt-1">
              {activeForApp?.stage === "awaiting_approval" ? (
                <Button
                  label={gt("Cancel request")}
                  tone="secondary"
                  onPress={() => {
                    void handoff
                      .cancelRequest(activeForApp.requestId)
                      .then(() => setConfirmOpen(false));
                  }}
                />
              ) : (
                <>
                  <Button
                    label={gt("Cancel")}
                    tone="secondary"
                    disabled={handoff.submitting}
                    onPress={() => setConfirmOpen(false)}
                  />
                  <Button
                    label={handoff.submitting ? gt("Sending…") : gt("Request install")}
                    tone="primary"
                    disabled={handoff.submitting || anyActive}
                    onPress={() => {
                      void handoff.requestAppInstall(props.appId).then((req) => {
                        if (req) setConfirmOpen(false);
                      });
                    }}
                  />
                </>
              )}
            </View>
          </ScrollView>
        </Sheet>
      ) : null}
    </>
  );
}
