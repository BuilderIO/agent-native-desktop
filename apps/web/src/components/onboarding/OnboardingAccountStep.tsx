import {
  DESKTOP_ORIGIN_ALLOWLIST,
  LABS_ORIGIN,
  desktopWorkspaces,
  reportWorkspaceAccount,
  resolveWorkspaceApps,
  withDispatchPane,
  workspaceAccountKey,
} from "@agent-native/shell";
import type { DesktopPreviewAccount, EnvironmentId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { CheckCircle2Icon } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { trackDesktopEvent } from "../../lib/analytics";
import { OnboardingAppPane } from "./OnboardingAppPane";

type AccountState = DesktopPreviewAccount | { readonly status: "checking" };

export const DISPATCH_ENTRY = resolveWorkspaceApps(
  withDispatchPane(desktopWorkspaces()),
  DESKTOP_ORIGIN_ALLOWLIST,
).entries.find((entry) => entry.catalogId === "dispatch");

const ACCOUNT_SIGN_IN_ENTRY = DISPATCH_ENTRY
  ? { ...DISPATCH_ENTRY, displayName: "Agent-Native" }
  : undefined;

/** The account can only be read from the desktop's Dispatch partition, so other hosts skip this step. */
export function canCheckAgentNativeAccount() {
  return window.desktopBridge?.preview !== undefined && DISPATCH_ENTRY !== undefined;
}

/** Signs in through Dispatch's own pane, so the account step shares Labs auth instead of adding its own. */
export function OnboardingAccountStep({
  environmentId,
  onContinue,
  onSkip,
}: {
  readonly environmentId: EnvironmentId;
  readonly onContinue: () => void;
  readonly onSkip: () => void;
}) {
  const gt = useGT();
  const bridge = window.desktopBridge?.preview;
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
  const [switchState, setSwitchState] = useState<"idle" | "confirm" | "busy" | "failed">("idle");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the Dispatch partition's session, which lives outside React
  useEffect(() => {
    if (!bridge || !DISPATCH_ENTRY) return;
    let current = true;
    const finish = (next: DesktopPreviewAccount) => {
      if (!current) return;
      if (next.status === "unavailable") setSigningIn(false);
      if (next.status === "signed-in") {
        reportWorkspaceAccount(LABS_ORIGIN, workspaceAccountKey(next.email));
      } else if (next.status === "signed-out") {
        reportWorkspaceAccount(LABS_ORIGIN, null);
      }
      setResult({ check: checkCount, account: next });
    };
    bridge
      .readAgentNativeAccount(environmentId, DISPATCH_ENTRY.profileId, DISPATCH_ENTRY.url)
      .then(finish, () => finish({ status: "unavailable" }));
    return () => {
      current = false;
    };
  }, [bridge, environmentId, checkCount]);

  async function switchAccount() {
    if (!bridge?.signOutAgentNativeAccount || !DISPATCH_ENTRY || switchState === "busy") return;
    setSwitchState("busy");
    trackDesktopEvent("onboarding.account_action", { action: "switch_started" }, environmentId);
    const { profileId, url } = DISPATCH_ENTRY;
    try {
      // The logout response only confirms the POST. Verify the shared session before opening login.
      const logout = await bridge.signOutAgentNativeAccount(environmentId, profileId, url);
      if (logout.status === "signed-out") {
        const next = await bridge.readAgentNativeAccount(environmentId, profileId, url);
        if (next.status === "signed-out") {
          reportWorkspaceAccount(LABS_ORIGIN, null);
          setResult({ check: checkCount, account: next });
          setSwitchState("idle");
          setSigningIn(true);
          return;
        }
        if (next.status === "signed-in") setResult({ check: checkCount, account: next });
      }
    } catch {
      // A bridge failure must not open the previous account's Apps page.
    }
    trackDesktopEvent("onboarding.account_action", { action: "switch_failed" }, environmentId);
    setSwitchState("failed");
  }

  if (ACCOUNT_SIGN_IN_ENTRY && signingIn && account.status !== "signed-in") {
    const returnToSetup = () => {
      setSigningIn(false);
      setCheckCount((count) => count + 1);
    };
    return (
      <OnboardingAppPane
        entry={ACCOUNT_SIGN_IN_ENTRY}
        setupPath="/sign-in?return=/dispatch/apps"
        backLabel={gt("Cancel sign-in")}
        environmentId={environmentId}
        onBack={returnToSetup}
        onAppNavigation={(path) => {
          // The embedded callback sets the Dispatch cookie. Only the new account read can confirm it.
          if (
            path === "/_agent-native/google/callback" ||
            path === "/dispatch/_agent-native/google/callback"
          ) {
            returnToSetup();
          } else if (path === "/dispatch/apps") {
            // Password sign-in can return directly to Apps. Keep the guest until the account is confirmed.
            setCheckCount((count) => count + 1);
          }
        }}
      />
    );
  }

  if (account.status === "checking") {
    return (
      <div className="mt-7 flex justify-center" role="status" aria-label={gt("Checking account")}>
        <Spinner size="md" tone="muted" />
      </div>
    );
  }

  if (account.status === "signed-in" && switchState !== "idle") {
    const busy = switchState === "busy";
    return (
      <div className="flex flex-col gap-3 text-center">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">
          <T>Switch Agent-Native accounts?</T>
        </h1>
        <p className="text-sm wrap-anywhere text-muted-foreground">
          {gt(
            "Sign out of {email} across Agent-Native apps on this desktop to use a different email.",
            { email: account.email },
          )}
        </p>
        {switchState === "failed" ? (
          <p role="alert" className="text-sm text-destructive">
            <T>Could not confirm sign-out. Try again.</T>
          </p>
        ) : null}
        <Button size="lg" disabled={busy} onClick={() => void switchAccount()}>
          {busy ? <Spinner size="sm" /> : null}
          <T>Sign out and continue</T>
        </Button>
        <Button
          variant="ghost-muted"
          disabled={busy}
          onClick={() => {
            if (switchState === "failed") setCheckCount((count) => count + 1);
            setSwitchState("idle");
          }}
        >
          <T>Cancel</T>
        </Button>
      </div>
    );
  }

  if (account.status === "signed-in") {
    return (
      <div className="flex flex-col items-center text-center">
        <h1 className="inline-flex items-center gap-2 text-2xl font-semibold tracking-tight text-foreground">
          <CheckCircle2Icon className="size-5 text-success-foreground" />
          <T>Connected</T>
        </h1>
        <p className="mt-1.5 max-w-full text-sm wrap-anywhere text-muted-foreground">
          {gt("Signed in as {email}.", { email: account.email })}
        </p>
        <div className="mt-6 flex w-full flex-col gap-2">
          <Button
            size="lg"
            className="w-full"
            onClick={() => {
              trackDesktopEvent(
                "onboarding.account_action",
                { action: "continued" },
                environmentId,
              );
              onContinue();
            }}
          >
            <T>Continue</T>
          </Button>
          {bridge?.signOutAgentNativeAccount ? (
            <Button size="sm" variant="ghost-muted" onClick={() => setSwitchState("confirm")}>
              <T>Use a different account</T>
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <h1 className="mb-4 text-center text-2xl font-semibold tracking-tight text-foreground">
        <T>Create or log in to your Agent-Native account</T>
      </h1>
      {account.status === "unavailable" ? (
        <p role="alert" className="text-sm text-destructive">
          <T>Could not check your account.</T>
        </p>
      ) : null}
      <Button
        size="lg"
        className="w-full"
        disabled={!DISPATCH_ENTRY}
        onClick={() => {
          trackDesktopEvent(
            "onboarding.account_action",
            { action: "sign_in_started" },
            environmentId,
          );
          setSigningIn(true);
        }}
      >
        <T>Sign in or create account</T>
      </Button>
      <div className="mt-2 flex items-center justify-center gap-2">
        {account.status === "unavailable" ? (
          <Button size="xs" variant="ghost-subtle" onClick={() => setCheckCount((n) => n + 1)}>
            <T>Retry</T>
          </Button>
        ) : null}
        <Button
          size="xs"
          variant="ghost-subtle"
          onClick={() => {
            trackDesktopEvent("onboarding.account_action", { action: "skipped" }, environmentId);
            onSkip();
          }}
        >
          <T>Skip for now</T>
        </Button>
      </div>
    </div>
  );
}
