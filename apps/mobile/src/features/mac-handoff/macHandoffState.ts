import { useAtom } from "@effect/atom-react";
import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthEnvironmentMaintainScope,
  AuthTerminalOperateScope,
  WS_METHODS,
  type DesktopHandoffApprovalChallenge,
  type DesktopHandoffModAction,
  type DesktopHandoffModRequestState,
  type DesktopHandoffModTargetKind,
  type DesktopHandoffPrepareApprovalInput,
  type DesktopHandoffReviewSummary,
  type DesktopHandoffReviewTargetKind,
  type DesktopHandoffSnapshot,
  type EnvironmentId,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { msg } from "gt-react-native";
import { useState } from "react";
import { Platform } from "react-native";

import { connectionAtomRuntime } from "../../connection/runtime";
import { m } from "../../i18n/messages";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  resolvePairedMacDestinations,
  selectPairedMac,
  type PairedMacDestination,
} from "./pairedMacs";

const handoffScheduler = createAtomCommandScheduler();

const desktopHandoffEnvironment = {
  state: createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
    label: "environment-data:desktop-handoff:state",
    tag: WS_METHODS.desktopHandoffSubscribe,
  }),
  getReview: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:desktop-handoff:review",
    tag: WS_METHODS.desktopHandoffGetReview,
  }),
  prepareApproval: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:desktop-handoff:prepare-approval",
    tag: WS_METHODS.desktopHandoffPrepareApproval,
  }),
  request: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:desktop-handoff:request",
    tag: WS_METHODS.desktopHandoffRequest,
    scheduler: handoffScheduler,
  }),
  cancel: createEnvironmentRpcCommand(connectionAtomRuntime, {
    label: "environment-data:desktop-handoff:cancel",
    tag: WS_METHODS.desktopHandoffCancel,
  }),
};

const selectedPairedMacIdAtom = Atom.make<EnvironmentId | null>(null).pipe(
  Atom.withLabel("mobile:mac-handoff:selected-environment"),
);

export function usePairedMacs() {
  const { environments } = useEnvironments();
  const maintainable = useEnvironmentsWithScope(environments, AuthEnvironmentMaintainScope);
  const terminal = useEnvironmentsWithScope(environments, AuthTerminalOperateScope);
  const [preferredId, setPreferredId] = useAtom(selectedPairedMacIdAtom);
  const destinations = resolvePairedMacDestinations(environments, maintainable);
  const selectedDestination = selectPairedMac(destinations, preferredId);
  const hasCapableMac = destinations.some((destination) => destination.supportsHandoff);

  return {
    destinations,
    canOpenApps:
      // Android currently shares a proxy override across all WebViews.
      Platform.OS === "ios" &&
      !!selectedDestination?.canOperate &&
      terminal.has(selectedDestination.environmentId),
    selectedDestination,
    selectDestination: (environmentId: EnvironmentId) => setPreferredId(environmentId),
    hasCapableMac,
  };
}

export interface MacHandoffSubmitResult {
  readonly state: DesktopHandoffModRequestState | null;
  readonly error: string | null;
}

export interface MacHandoffController {
  readonly destination: PairedMacDestination | null;
  readonly snapshot: DesktopHandoffSnapshot | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly submitting: boolean;
  readonly commandError: string | null;
  readonly clearCommandError: () => void;
  readonly refresh: () => void;
  readonly submitRequest: (input: {
    readonly targetKind: DesktopHandoffModTargetKind;
    readonly targetId: string;
    readonly action: DesktopHandoffModAction;
    readonly expectedReviewDigest?: string;
    readonly appId?: string;
    readonly baseVersion?: string;
    readonly modVersion?: string;
    readonly approvalId?: string;
  }) => Promise<DesktopHandoffModRequestState | null>;
  readonly prepareApproval: (input: DesktopHandoffPrepareApprovalInput) => Promise<{
    readonly challenge: DesktopHandoffApprovalChallenge | null;
    readonly error: string | null;
  }>;
  readonly requestAppInstall: (appId: string) => Promise<DesktopHandoffModRequestState | null>;
  readonly requestAppRollback: (appId: string) => Promise<DesktopHandoffModRequestState | null>;
  readonly requestT3ModPreview: (modId: string) => Promise<DesktopHandoffModRequestState | null>;
  readonly requestReviewedModApply: (input: {
    readonly appId: string;
    readonly modId: string;
    readonly baseVersion: string;
    readonly modVersion: string;
    readonly approvalId?: string;
  }) => Promise<MacHandoffSubmitResult>;
  readonly requestReviewedModUndo: (input: {
    readonly appId: string;
    readonly modId: string;
    readonly baseVersion: string;
    readonly modVersion: string;
    readonly approvalId?: string;
  }) => Promise<MacHandoffSubmitResult>;
  readonly requestMacSetup: (
    targetKind: DesktopHandoffReviewTargetKind,
    targetId: string,
  ) => Promise<MacHandoffSubmitResult>;
  readonly requestKeep: (
    targetKind: DesktopHandoffReviewTargetKind,
    targetId: string,
    expectedReviewDigest: string,
  ) => Promise<DesktopHandoffModRequestState | null>;
  readonly requestDiscard: (
    targetKind: DesktopHandoffReviewTargetKind,
    targetId: string,
  ) => Promise<DesktopHandoffModRequestState | null>;
  readonly requestRollback: (
    targetKind: DesktopHandoffModTargetKind,
    targetId: string,
  ) => Promise<DesktopHandoffModRequestState | null>;
  readonly cancelRequest: (requestId: string) => Promise<boolean>;
  readonly fetchReview: (
    targetKind: DesktopHandoffReviewTargetKind,
    targetId: string,
  ) => Promise<{
    readonly review: DesktopHandoffReviewSummary | null;
    readonly error: string | null;
  }>;
}

export function useMacHandoff(destination: PairedMacDestination | null): MacHandoffController {
  const canSubscribe = destination !== null && destination.online && destination.supportsHandoff;
  const subscription = useEnvironmentQuery(
    canSubscribe
      ? desktopHandoffEnvironment.state({
          environmentId: destination.environmentId,
          input: {},
        })
      : null,
  );
  const runRequest = useAtomCommand(desktopHandoffEnvironment.request, { reportFailure: false });
  const runPrepareApproval = useAtomCommand(desktopHandoffEnvironment.prepareApproval, {
    reportFailure: false,
  });
  const runCancel = useAtomCommand(desktopHandoffEnvironment.cancel, { reportFailure: false });
  const runReview = useAtomCommand(desktopHandoffEnvironment.getReview, { reportFailure: false });
  const [submitting, setSubmitting] = useState(false);
  const [commandError, setCommandError] = useState<string | null>(null);

  const submitRequestWithResult = async (input: {
    readonly targetKind: DesktopHandoffModTargetKind;
    readonly targetId: string;
    readonly action: DesktopHandoffModAction;
    readonly expectedReviewDigest?: string;
    readonly appId?: string;
    readonly baseVersion?: string;
    readonly modVersion?: string;
    readonly approvalId?: string;
  }): Promise<MacHandoffSubmitResult> => {
    if (!destination) {
      const error = m(msg("No paired Mac is selected."));
      setCommandError(error);
      return { state: null, error };
    }
    if (!destination.online) {
      const error = m(
        msg`${{ mac: destination.name }} is offline. Reconnect your Mac and try again.`,
      );
      setCommandError(error);
      return { state: null, error };
    }
    if (!destination.supportsHandoff) {
      const error = m(msg`${{ mac: destination.name }} does not support mobile handoff yet.`);
      setCommandError(error);
      return { state: null, error };
    }
    if (!destination.canOperate) {
      const error = m(msg`This device has read-only access on ${{ mac: destination.name }}.`);
      setCommandError(error);
      return { state: null, error };
    }
    setSubmitting(true);
    setCommandError(null);
    const result = await runRequest({
      environmentId: destination.environmentId,
      input,
    });
    setSubmitting(false);
    if (result._tag === "Success") {
      return { state: result.value, error: null };
    }
    const failure = squashAtomCommandFailure(result);
    const error =
      failure instanceof Error && failure.message.trim().length > 0
        ? failure.message
        : m(msg`Could not send request to ${{ mac: destination.name }}.`);
    setCommandError(error);
    return { state: null, error };
  };

  const submitRequest: MacHandoffController["submitRequest"] = async (input) =>
    (await submitRequestWithResult(input)).state;

  const prepareApproval: MacHandoffController["prepareApproval"] = async (input) => {
    if (!destination) {
      return { challenge: null, error: m(msg("No paired Mac is selected.")) };
    }
    if (!destination.online || !destination.supportsHandoff) {
      return { challenge: null, error: m(msg`${{ mac: destination.name }} is offline.`) };
    }
    if (!destination.canOperate) {
      return {
        challenge: null,
        error: m(msg`This device has read-only access on ${{ mac: destination.name }}.`),
      };
    }
    const result = await runPrepareApproval({
      environmentId: destination.environmentId,
      input,
    });
    if (result._tag === "Success") {
      return { challenge: result.value, error: null };
    }
    const failure = squashAtomCommandFailure(result);
    return {
      challenge: null,
      error:
        failure instanceof Error && failure.message.trim().length > 0
          ? failure.message
          : m(msg`Could not load mod details from ${{ mac: destination.name }}.`),
    };
  };

  const cancelRequest: MacHandoffController["cancelRequest"] = async (requestId) => {
    if (!destination || !destination.online || !destination.canOperate) return false;
    setCommandError(null);
    const result = await runCancel({
      environmentId: destination.environmentId,
      input: { requestId },
    });
    if (result._tag === "Success") return result.value.cancelled;
    const failure = squashAtomCommandFailure(result);
    setCommandError(
      failure instanceof Error && failure.message.trim().length > 0
        ? failure.message
        : m(msg`Could not cancel request on ${{ mac: destination.name }}.`),
    );
    return false;
  };

  const fetchReview: MacHandoffController["fetchReview"] = async (targetKind, targetId) => {
    if (!destination) {
      return { review: null, error: m(msg("No paired Mac is selected.")) };
    }
    if (!destination.online || !destination.supportsHandoff) {
      return { review: null, error: m(msg`${{ mac: destination.name }} is offline.`) };
    }
    if (!destination.canOperate) {
      return {
        review: null,
        error: m(msg`This device has read-only access on ${{ mac: destination.name }}.`),
      };
    }
    const result = await runReview({
      environmentId: destination.environmentId,
      input: { targetKind, targetId },
    });
    if (result._tag === "Success") {
      return { review: result.value, error: null };
    }
    const failure = squashAtomCommandFailure(result);
    return {
      review: null,
      error:
        failure instanceof Error && failure.message.trim().length > 0
          ? failure.message
          : m(msg`Could not load changes from ${{ mac: destination.name }}.`),
    };
  };

  return {
    destination,
    snapshot: canSubscribe ? subscription.data : null,
    loading: canSubscribe && subscription.isPending && subscription.data === null,
    error: canSubscribe ? subscription.error : null,
    submitting,
    commandError,
    clearCommandError: () => setCommandError(null),
    refresh: subscription.refresh,
    submitRequest,
    prepareApproval,
    requestAppInstall: (appId) =>
      submitRequest({ targetKind: "app", targetId: appId, action: "install" }),
    requestAppRollback: (appId) =>
      submitRequest({ targetKind: "app", targetId: appId, action: "rollback" }),
    requestT3ModPreview: (modId) =>
      submitRequest({ targetKind: "t3_mod", targetId: modId, action: "install" }),
    requestReviewedModApply: ({ appId, modId, baseVersion, modVersion, approvalId }) =>
      submitRequestWithResult({
        targetKind: "reviewed_mod",
        targetId: modId,
        action: "install",
        appId,
        baseVersion,
        modVersion,
        ...(approvalId ? { approvalId } : {}),
      }),
    requestReviewedModUndo: ({ appId, modId, baseVersion, modVersion, approvalId }) =>
      submitRequestWithResult({
        targetKind: "reviewed_mod",
        targetId: modId,
        action: "rollback",
        appId,
        baseVersion,
        modVersion,
        ...(approvalId ? { approvalId } : {}),
      }),
    requestMacSetup: (targetKind, targetId) =>
      submitRequestWithResult({
        targetKind,
        targetId,
        action: "setup",
      }),
    requestKeep: (targetKind, targetId, expectedReviewDigest) =>
      submitRequest({ targetKind, targetId, action: "keep", expectedReviewDigest }),
    requestDiscard: (targetKind, targetId) =>
      submitRequest({ targetKind, targetId, action: "discard" }),
    requestRollback: (targetKind, targetId) =>
      submitRequest({ targetKind, targetId, action: "rollback" }),
    cancelRequest,
    fetchReview,
  };
}

const openPhoneApp = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:desktop-handoff:open-app",
  tag: WS_METHODS.desktopHandoffOpenApp,
});

export const useOpenPhoneApp = () => useAtomCommand(openPhoneApp, { reportFailure: false });

const editPhoneApp = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:desktop-handoff:edit-app",
  tag: WS_METHODS.desktopHandoffEditApp,
});
export const useEditPhoneApp = () => useAtomCommand(editPhoneApp, { reportFailure: false });
export const useRequestDesktopHandoff = () =>
  useAtomCommand(desktopHandoffEnvironment.request, { reportFailure: false });
