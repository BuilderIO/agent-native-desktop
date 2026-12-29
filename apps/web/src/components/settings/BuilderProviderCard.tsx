import {
  BUILDER_PROVIDER_DISPLAY_NAME,
  ProviderDriverKind,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ServerProvider } from "@t3tools/contracts/server";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { msg, T, useGT, useMessages } from "gt-react";

import { m } from "../../i18n/messages";
import { ensureLocalApi } from "../../localApi";
import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { deriveBuilderConnection } from "./BuilderProviderCard.logic";
import { useBuilderSignIn } from "./builderSignIn";

const PI_DRIVER = ProviderDriverKind.make("pi");

function BuilderIcon() {
  return (
    <ProviderInstanceIcon driverKind={PI_DRIVER} displayName={BUILDER_PROVIDER_DISPLAY_NAME} />
  );
}

function useBuilderConnection(input: {
  readonly environmentId: EnvironmentId;
  readonly instance: ProviderInstanceConfig | undefined;
  readonly liveProvider: ServerProvider | undefined;
}) {
  const connectBuilder = useAtomCommand(serverEnvironment.connectBuilder, {
    reportFailure: false,
  });
  const disconnectBuilder = useAtomCommand(serverEnvironment.disconnectBuilder, {
    reportFailure: false,
  });
  const { signIn, phase } = useBuilderSignIn(input.environmentId);
  const resolve = useMessages();
  const connection = deriveBuilderConnection(
    {
      instanceConfigured: input.instance !== undefined,
      provider: input.liveProvider,
      phase,
    },
    resolve,
  );

  const connect = async () => {
    const attempt = signIn.begin();
    const result = await connectBuilder({ environmentId: input.environmentId, input: {} });
    if (result._tag !== "Success") {
      signIn.abandon(attempt);
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: m(msg("Could not connect Builder.io")),
          description: error instanceof Error ? error.message : m(msg("Try again in a moment.")),
        });
      }
      return;
    }
    signIn.waiting(attempt, result.value.expiresInMs);
    try {
      await ensureLocalApi().shell.openExternal(result.value.authUrl);
    } catch {
      signIn.abandon(attempt);
      toastManager.add({
        type: "error",
        title: m(msg("Could not open your browser")),
        description: m(msg("Open Builder.io in your browser and try connecting again.")),
      });
    }
  };

  const disconnect = async () => {
    const result = await disconnectBuilder({ environmentId: input.environmentId, input: {} });
    signIn.reset();
    if (result._tag !== "Success" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: m(msg("Could not disconnect Builder.io")),
        description: error instanceof Error ? error.message : m(msg("Try again in a moment.")),
      });
    }
  };

  return { connection, connect, disconnect };
}

interface BuilderProviderCardProps {
  readonly environmentId: EnvironmentId;
  readonly instance: ProviderInstanceConfig | undefined;
  readonly liveProvider: ServerProvider | undefined;
  readonly mode: "list" | "editor";
  readonly selected: boolean;
  readonly readOnly: boolean;
  readonly onSelect: () => void;
}

/** Builder.io in the provider list: sign in once, then its models appear in the model picker. */
export function BuilderProviderCard(props: BuilderProviderCardProps) {
  const { connection, connect, disconnect } = useBuilderConnection(props);
  const gt = useGT();
  const busy = connection.state === "preparing";
  const actionLabel =
    connection.state === "needs-attention"
      ? gt`Reconnect`
      : connection.state === "waiting" || connection.state === "expired"
        ? gt`Try again`
        : gt`Connect`;

  if (props.mode === "list") {
    return (
      <div
        data-slot="settings-row"
        data-builder-provider
        className={cn(
          "group flex min-h-18 items-center gap-3 px-3 py-3 transition-colors sm:px-4",
          props.selected ? "bg-foreground/[0.06]" : "hover:bg-muted/25",
        )}
      >
        <div className="relative flex min-w-0 flex-1 items-start gap-3 text-left">
          <button
            type="button"
            className="absolute inset-0 cursor-pointer rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={props.onSelect}
            aria-label={gt`Select ${{ name: BUILDER_PROVIDER_DISPLAY_NAME }}`}
            aria-pressed={props.selected}
          />
          <BuilderIcon />
          <span className="pointer-events-none min-w-0 flex-1">
            <span className="block truncate text-sm font-medium text-foreground">
              {BUILDER_PROVIDER_DISPLAY_NAME}
            </span>
            <span className="mt-0.5 block text-xs leading-normal text-muted-foreground/80">
              {connection.label}
            </span>
          </span>
        </div>
        {connection.state === "connected" || props.readOnly ? null : (
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => void connect()}
            className="shrink-0"
          >
            {busy ? <Spinner size="sm" /> : null}
            {actionLabel}
          </Button>
        )}
      </div>
    );
  }

  return (
    <SettingsSection title={BUILDER_PROVIDER_DISPLAY_NAME} icon={<BuilderIcon />}>
      <SettingsRow
        title={gt`Status`}
        description={connection.description}
        control={
          props.readOnly ? null : (
            <div className="flex shrink-0 items-center gap-2">
              {connection.state === "connected" ? (
                <Button size="sm" variant="outline" onClick={() => void disconnect()}>
                  <T>Disconnect</T>
                </Button>
              ) : (
                <Button size="sm" disabled={busy} onClick={() => void connect()}>
                  {busy ? <Spinner size="sm" /> : null}
                  {actionLabel}
                </Button>
              )}
            </div>
          )
        }
        status={connection.label}
      />
    </SettingsSection>
  );
}
