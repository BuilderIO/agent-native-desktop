import {
  DESKTOP_ORIGIN_ALLOWLIST,
  desktopWorkspaces,
  resolveWorkspaceApps,
  withDispatchPane,
  WorkspaceAppSurface,
} from "@agent-native/shell";
import type { DesktopPreviewAccount, EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon, CheckCircle2Icon } from "lucide-react";
import { useEffect, useState } from "react";

import { isElectron } from "../../env";
import { ensureLocalApi } from "../../localApi";
import { WorkspaceAppAutomation } from "../preview/WorkspaceAppAutomation";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";

type AccountState = DesktopPreviewAccount | { readonly status: "checking" };

const DISPATCH_ENTRY = resolveWorkspaceApps(
  withDispatchPane(desktopWorkspaces(true)),
  DESKTOP_ORIGIN_ALLOWLIST,
).entries.find((entry) => entry.catalogId === "dispatch");

function getPreviewConfig(environmentId: EnvironmentId, profileId: string) {
  const bridge = window.desktopBridge?.preview;
  if (!bridge) return Promise.reject(new Error("Desktop bridge unavailable"));
  return bridge.getPreviewConfig(environmentId, profileId);
}

/** Signs in through Dispatch's own pane, so the account step shares Labs auth instead of adding its own. */
export function OnboardingAccountStep({
  environmentId,
  onContinue,
}: {
  readonly environmentId: EnvironmentId;
  readonly onContinue: () => void;
}) {
  const gt = useGT();
  const bridge = isElectron ? window.desktopBridge?.preview : undefined;
  const [checkCount, setCheckCount] = useState(0);
  const [result, setResult] = useState<{
    readonly check: number;
    readonly account: DesktopPreviewAccount;
  } | null>(null);
  const account: AccountState =
    !bridge || !DISPATCH_ENTRY
      ? { status: "signed-out" }
      : result?.check === checkCount
        ? result.account
        : { status: "checking" };
  const [signingIn, setSigningIn] = useState(false);
  const [openError, setOpenError] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the Dispatch partition's session, which lives outside React
  useEffect(() => {
    if (!bridge || !DISPATCH_ENTRY) return;
    let current = true;
    bridge.readAgentNativeAccount(environmentId, DISPATCH_ENTRY.profileId, DISPATCH_ENTRY.url).then(
      (next) => current && setResult({ check: checkCount, account: next }),
      () => current && setResult({ check: checkCount, account: { status: "unavailable" } }),
    );
    return () => {
      current = false;
    };
  }, [bridge, environmentId, checkCount]);

  function signIn() {
    if (!DISPATCH_ENTRY) return;
    setOpenError(false);
    if (isElectron) {
      setSigningIn(true);
    } else {
      void ensureLocalApi()
        .shell.openExternal(DISPATCH_ENTRY.url)
        .catch(() => setOpenError(true));
    }
  }

  if (signingIn && DISPATCH_ENTRY) {
    return (
      <div className="absolute inset-0 z-20 flex min-h-0 flex-col bg-background">
        <WorkspaceAppAutomation environmentId={environmentId} visibleThreadId={null} />
        <div className="border-b border-border p-2">
          <Button
            size="sm"
            variant="ghost-muted"
            onClick={() => {
              setSigningIn(false);
              setCheckCount((count) => count + 1);
            }}
          >
            <ArrowLeftIcon className="size-3.5" />
            <T>Back to setup</T>
          </Button>
        </div>
        <div className="relative min-h-0 flex-1">
          <WorkspaceAppSurface
            entry={DISPATCH_ENTRY}
            environmentId={environmentId}
            getConfig={getPreviewConfig}
          />
        </div>
      </div>
    );
  }

  if (account.status === "checking") {
    return (
      <div className="mt-7 flex justify-center" role="status" aria-label={gt("Checking account")}>
        <Spinner size="md" tone="muted" />
      </div>
    );
  }

  if (account.status === "signed-in") {
    return (
      <div className="mt-6 flex flex-col items-center text-center">
        <div className="inline-flex items-center gap-1.5 rounded-full bg-success/12 px-3 py-1 text-xs font-medium text-success-foreground">
          <CheckCircle2Icon className="size-3.5" />
          <T>Connected</T>
        </div>
        <p className="mt-3 text-sm text-muted-foreground">
          {gt("Signed in as {email}.", { email: account.email })}
        </p>
        <div className="mt-6 flex w-full flex-col gap-2">
          <Button size="lg" className="w-full" onClick={onContinue}>
            <T>Continue</T>
          </Button>
          <Button size="sm" variant="ghost-muted" onClick={signIn}>
            <T>Use a different account</T>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-7 flex flex-col gap-3">
      {account.status === "unavailable" ? (
        <p role="alert" className="text-sm text-destructive">
          <T>Could not check your account.</T>
        </p>
      ) : null}
      {openError ? (
        <p role="alert" className="text-sm text-destructive">
          <T>Could not open the app. Please try again.</T>
        </p>
      ) : null}
      <Button size="lg" className="w-full" disabled={!DISPATCH_ENTRY} onClick={signIn}>
        <T>Sign in or create account</T>
      </Button>
      <div className="mt-2 flex items-center justify-center gap-2">
        {account.status === "unavailable" ? (
          <Button size="xs" variant="ghost-subtle" onClick={() => setCheckCount((n) => n + 1)}>
            <T>Retry</T>
          </Button>
        ) : null}
        <Button size="xs" variant="ghost-subtle" onClick={onContinue}>
          <T>Skip for now</T>
        </Button>
      </div>
    </div>
  );
}
