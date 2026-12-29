import { configuredHostedAppUrl } from "../../hostedPairing";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthEnvironmentMaintainScope,
  AuthStandardClientScopes,
  AuthTerminalOperateScope,
  type AuthPairingCredentialResult,
} from "@t3tools/contracts/auth";
import { type AdvertisedEndpoint } from "@t3tools/contracts/remoteAccess";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import * as DateTime from "effect/DateTime";
import { CircleCheckIcon, CopyIcon, QrCodeIcon, RefreshCwIcon, WifiIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { T, useGT, useMessages } from "gt-react";

import { m as resolveMessage } from "~/i18n/messages";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import {
  clearPairMobileResume,
  isPairMobileResumePending,
  savePairMobileResume,
} from "~/lib/pairMobileResume";
import { authEnvironment } from "~/state/auth";
import {
  desktopNetworkAccessStateAtom,
  refreshDesktopNetworkAccessState,
} from "~/state/desktopNetworkAccess";
import { usePrimaryEnvironment } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { useUiStateStore } from "~/uiStateStore";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { QRCodeSvg } from "../ui/qr-code";
import { Spinner } from "../ui/spinner";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  resolveDirectPairingUrl as resolveDesktopPairingUrl,
  resolveHostedPairingUrl,
  resolveAdvertisedEndpointPairingUrl,
  resolveCurrentOriginPairingUrl,
  selectPairingEndpoint,
} from "@t3tools/client-runtime/environment-access";

const EMPTY_ENDPOINTS: ReadonlyArray<AdvertisedEndpoint> = [];

function PairMobileQrDialogBody({
  onClose,
  onRefresh,
  onOpenSharingSettings,
}: {
  readonly onClose: () => void;
  readonly onRefresh: () => void;
  readonly onOpenSharingSettings?: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const primaryEnvironment = usePrimaryEnvironment();
  const environmentId = primaryEnvironment?.environmentId ?? null;
  const desktopBridge = typeof window !== "undefined" ? window.desktopBridge : undefined;
  const defaultAdvertisedEndpointKey = useUiStateStore(
    (state) => state.defaultAdvertisedEndpointKey,
  );
  const desktopNetworkAccess = useEnvironmentQuery(
    desktopBridge ? desktopNetworkAccessStateAtom : null,
    m,
  );
  const createPairingCredential = useAtomCommand(authEnvironment.createPairingCredential, {
    reportFailure: false,
  });

  const [pairing, setPairing] = useState<AuthPairingCredentialResult | null>(null);
  const credential = pairing?.credential ?? null;
  const [isCreating, setIsCreating] = useState(true);
  const [createError, setCreateError] = useState<string | null>(null);
  const [isEnablingNetwork, setIsEnablingNetwork] = useState(false);

  const { copyToClipboard } = useCopyToClipboard<string>({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not copy pairing link`,
          description: error.message,
        }),
      );
    },
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- requests a fresh one-time pairing credential from the desktop server when the modal mounts or refreshes
  useEffect(() => {
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        if (environmentId === null) {
          if (!cancelled) {
            setCreateError(gt`No active desktop environment found.`);
            setIsCreating(false);
          }
          return;
        }
        if (!readEnvironmentScope(environmentId, AuthAccessWriteScope)) {
          if (!cancelled) {
            setCreateError(gt`This session does not have permission to create pairing codes.`);
            setIsCreating(false);
          }
          return;
        }
        const scopes = AuthStandardClientScopes.filter((scope) =>
          readEnvironmentScope(environmentId, scope),
        );
        if (scopes.length === 0) {
          if (!cancelled) {
            setCreateError(gt`No delegatable permissions available for pairing.`);
            setIsCreating(false);
          }
          return;
        }

        const result = await createPairingCredential({
          environmentId,
          input: { label: gt`Mobile`, scopes },
        });
        if (cancelled) return;
        if (result._tag === "Success") {
          setPairing(result.value);
          setCreateError(null);
        } else if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          setCreateError(
            error instanceof Error
              ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
              : gt`Failed to create pairing QR code.`,
          );
        }
        setIsCreating(false);
      })();
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [createPairingCredential, environmentId, gt]);

  const handleRefreshCredential = onRefresh;

  const canReadAccess = useEnvironmentScope(environmentId, AuthAccessReadScope);
  const access = useEnvironmentQuery(
    environmentId !== null && canReadAccess
      ? authEnvironment.accessChanges({ environmentId, input: null })
      : null,
    m,
  );
  // The server drops a code from this list when a device uses it, which is how this Mac knows
  // the phone that scanned this very code is connected.
  const links = access.data?.type === "snapshot" ? access.data.payload.pairingLinks : null;
  const listed = links?.some((link) => link.id === pairing?.id) === true;
  const [wasListed, setWasListed] = useState(false);
  if (listed && !wasListed) setWasListed(true);
  const paired =
    wasListed &&
    links !== null &&
    !listed &&
    pairing !== null &&
    DateTime.isFutureUnsafe(pairing.expiresAt);
  const fullAccess =
    environmentId !== null && readEnvironmentScope(environmentId, AuthTerminalOperateScope);

  const endpoints = desktopNetworkAccess.data?.advertisedEndpoints ?? EMPTY_ENDPOINTS;
  const shareableEndpoints = endpoints.filter(
    (endpoint) => endpoint.status !== "unavailable" && endpoint.reachability !== "loopback",
  );
  const selectedEndpoint = selectPairingEndpoint(shareableEndpoints, defaultAdvertisedEndpointKey);
  const endpointUrl = desktopNetworkAccess.data?.serverExposureState?.endpointUrl ?? null;
  const networkLoading =
    Boolean(desktopBridge) && desktopNetworkAccess.data === null && desktopNetworkAccess.isPending;
  const hasTailscale = shareableEndpoints.some((endpoint) => endpoint.provider.id === "tailscale");

  const qrPairingUrl = (() => {
    if (!credential) return null;
    if (selectedEndpoint) {
      return resolveAdvertisedEndpointPairingUrl(
        selectedEndpoint,
        credential,
        configuredHostedAppUrl(),
      );
    }
    if (endpointUrl) {
      const hosted = resolveHostedPairingUrl(endpointUrl, credential, configuredHostedAppUrl());
      if (hosted) return hosted;
      const direct = resolveDesktopPairingUrl(endpointUrl, credential);
      if (direct && !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/i.test(direct)) {
        return direct;
      }
    }
    const currentOrigin = resolveCurrentOriginPairingUrl(credential, configuredHostedAppUrl());
    if (
      currentOrigin &&
      !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/i.test(currentOrigin)
    ) {
      return currentOrigin;
    }
    return null;
  })();

  const canEnableLocalNetwork =
    Boolean(desktopBridge) &&
    environmentId !== null &&
    readEnvironmentScope(environmentId, AuthEnvironmentMaintainScope);

  const handleEnableLocalNetwork = async () => {
    if (!desktopBridge) return;
    setIsEnablingNetwork(true);
    // Turning this on restarts the app, which then reopens this dialog.
    savePairMobileResume();
    try {
      await desktopBridge.setServerExposureMode("network-accessible");
      refreshDesktopNetworkAccessState();
    } catch (error) {
      clearPairMobileResume();
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not turn on network access`,
          description: error instanceof Error ? error.message : String(error),
        }),
      );
    }
    setIsEnablingNetwork(false);
  };

  return (
    <DialogPopup className="max-w-sm">
      <DialogHeader>
        <DialogTitle>
          <span className="inline-flex items-center gap-2">
            <QrCodeIcon className="size-4" />
            <T>Pair Mobile</T>
          </span>
        </DialogTitle>
        {!paired ? (
          <DialogDescription>
            <T>On your phone, tap Add, then Connect Mac.</T>
          </DialogDescription>
        ) : null}
      </DialogHeader>
      <DialogPanel>
        <div className="flex flex-col items-center gap-4">
          {paired ? (
            <div className="flex h-56 flex-col items-center justify-center gap-3" role="status">
              <CircleCheckIcon className="size-10 text-success" />
              <p className="text-sm font-medium text-foreground">
                <T>Phone connected</T>
              </p>
            </div>
          ) : (isCreating && !credential) || networkLoading ? (
            <div className="flex h-56 w-56 flex-col items-center justify-center gap-2 rounded-2xl border border-border/60 bg-muted/20">
              <Spinner className="size-5" />
              <p className="text-xs text-muted-foreground">
                <T>Creating pairing QR code…</T>
              </p>
            </div>
          ) : createError ? (
            <div className="flex w-full flex-col items-center gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-center">
              <p className="text-xs text-destructive">{createError}</p>
              <Button size="sm" variant="outline" onClick={handleRefreshCredential}>
                <RefreshCwIcon className="size-3.5" />
                <T>Try again</T>
              </Button>
            </div>
          ) : qrPairingUrl ? (
            <>
              <div className="rounded-2xl bg-white p-3 shadow-xs">
                <QRCodeSvg
                  value={qrPairingUrl}
                  size={200}
                  level="M"
                  marginSize={1}
                  title={gt`Pair mobile QR code`}
                />
              </div>
              <div className="flex flex-col gap-1 text-center text-xs text-muted-foreground">
                {selectedEndpoint ? <p>{selectedEndpoint.label}</p> : null}
                {fullAccess ? (
                  <p>
                    <T>This phone can use files and run commands on this Mac.</T>
                  </p>
                ) : null}
                {desktopBridge && !hasTailscale ? (
                  <p>
                    <T>To use apps away from home, set up Tailscale.</T>
                  </p>
                ) : null}
              </div>
              <div className="flex w-full items-center justify-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    copyToClipboard(qrPairingUrl, qrPairingUrl);
                    toastManager.add(
                      stackedThreadToast({
                        type: "success",
                        title: gt`Copied pairing link`,
                      }),
                    );
                  }}
                >
                  <CopyIcon className="size-3.5" />
                  <T>Copy link</T>
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={isCreating}
                  onClick={handleRefreshCredential}
                >
                  <RefreshCwIcon className="size-3.5" />
                  <T>New code</T>
                </Button>
              </div>
            </>
          ) : (
            <div className="flex w-full flex-col items-center gap-3 rounded-xl border border-border/60 bg-muted/20 p-4 text-center">
              <p className="text-xs text-muted-foreground">
                <T>Turn on local network access so your phone can scan and connect to this Mac.</T>
              </p>
              {canEnableLocalNetwork ? (
                <p className="text-xs text-muted-foreground">
                  <T>The app restarts and returns here.</T>
                </p>
              ) : null}
              {canEnableLocalNetwork ? (
                <Button
                  size="sm"
                  disabled={isEnablingNetwork}
                  onClick={() => void handleEnableLocalNetwork()}
                >
                  <WifiIcon className="size-3.5" />
                  {isEnablingNetwork ? gt`Turning on…` : gt`Turn on network access`}
                </Button>
              ) : null}
              {credential ? (
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    copyToClipboard(credential, credential);
                    toastManager.add(
                      stackedThreadToast({
                        type: "success",
                        title: gt`Copied pairing code`,
                      }),
                    );
                  }}
                >
                  <CopyIcon className="size-3" />
                  <T>Copy pairing code</T>
                </Button>
              ) : null}
            </div>
          )}
        </div>
      </DialogPanel>
      <DialogFooter variant="bare">
        {onOpenSharingSettings ? (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              onClose();
              onOpenSharingSettings();
            }}
          >
            <T>Sharing &amp; access</T>
          </Button>
        ) : null}
        <Button size="sm" variant="outline" onClick={onClose}>
          <T>Done</T>
        </Button>
      </DialogFooter>
    </DialogPopup>
  );
}

export function PairMobileQrDialog({
  open,
  onOpenChange,
  onOpenSharingSettings,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onOpenSharingSettings?: () => void;
}) {
  const [refreshKey, setRefreshKey] = useState(0);
  const changeOpen = (next: boolean) => {
    if (!next) clearPairMobileResume();
    onOpenChange(next);
  };
  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      {open ? (
        <PairMobileQrDialogBody
          key={refreshKey}
          onClose={() => changeOpen(false)}
          onRefresh={() => setRefreshKey((current) => current + 1)}
          onOpenSharingSettings={onOpenSharingSettings}
        />
      ) : null}
    </Dialog>
  );
}

/** Reopens the dialog after the restart that turning on network access causes. */
export function PairMobileResumeHost() {
  const [open, setOpen] = useState(isPairMobileResumePending);
  const environmentId = usePrimaryEnvironment()?.environmentId ?? null;
  const ready = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  return open && ready ? <PairMobileQrDialog open onOpenChange={setOpen} /> : null;
}
