import type { ApprovalView, Result } from "./core.ts";

/** The narrow surface required from the desktop-owned root runtime. */
export interface PairingApprovalRuntime {
  list(): readonly ApprovalView[];
  decide(id: string, approve: boolean): Result<void>;
}

/** Exact value returned by the trusted main-process prepareNativeHostInstall adapter. */
export interface PendingNativeHostInstall {
  readonly approval: ApprovalView;
  readonly extensionId: string;
  readonly profileRoot: string;
  install(): Promise<Result<unknown>>;
}

export type PairingApprovalView = ApprovalView &
  Readonly<{ extensionId: string; profileRoot: string }>;
export type PairingDecision =
  | "installed"
  | "denied"
  | "expired"
  | "missing"
  | "unavailable"
  | "unauthenticated"
  | "revoked"
  | "undeclared"
  | "invalid"
  | "install-failed";

export function createPairingOwner(options: {
  approvals: PairingApprovalRuntime;
  /** Must be supplied by trusted desktop main code; never bind renderer fields here. */
  prepare?: () => Promise<Result<PendingNativeHostInstall>>;
}) {
  const pendingById = new Map<string, PendingNativeHostInstall>();
  let closed = false;

  const list = (): readonly PairingApprovalView[] => {
    if (closed) return Object.freeze([]);
    const active = options.approvals.list();
    const activeIds = new Set(active.map((approval) => approval.id));
    for (const id of pendingById.keys()) if (!activeIds.has(id)) pendingById.delete(id);
    return Object.freeze(
      active.flatMap((approval) => {
        const pending = pendingById.get(approval.id);
        if (!pending || approval.capability !== "chrome.pair") return [];
        return [
          Object.freeze({
            ...approval,
            extensionId: pending.extensionId,
            profileRoot: pending.profileRoot,
          }),
        ];
      }),
    );
  };

  const prepare = async (): Promise<Result<ApprovalView>> => {
    if (closed || !options.prepare) return { status: "unavailable" };
    let result: Result<PendingNativeHostInstall>;
    try {
      result = await options.prepare();
    } catch {
      return { status: "unavailable" };
    }
    if (result.status !== "ok") return result;

    const candidate = result.value;
    if (!candidate || !Object.isFrozen(candidate)) return { status: "invalid" };
    const approval = candidate.approval;
    if (
      !approval ||
      !Object.isFrozen(approval) ||
      approval.capability !== "chrome.pair" ||
      typeof approval.id !== "string" ||
      typeof candidate.extensionId !== "string" ||
      candidate.extensionId.length === 0 ||
      typeof candidate.profileRoot !== "string" ||
      candidate.profileRoot.length === 0 ||
      typeof candidate.install !== "function"
    )
      return { status: "invalid" };

    // A prepare that completes after shutdown is explicitly denied and never retained.
    if (closed) {
      options.approvals.decide(approval.id, false);
      return { status: "unavailable" };
    }
    if (!options.approvals.list().some((item) => item.id === approval.id))
      return { status: "revoked" };
    if (pendingById.has(approval.id)) return { status: "invalid" };
    pendingById.set(approval.id, candidate);
    return { status: "ok", value: approval };
  };

  const decide = async (id: string, approve: boolean): Promise<PairingDecision> => {
    if (closed) return "unavailable";
    const pending = pendingById.get(id);
    // Do not let this owner approve unrelated root-runtime requests.
    if (!pending) return "missing";

    const decision = options.approvals.decide(id, approve);
    if (decision.status !== "ok") {
      if (decision.status === "expired" || decision.status === "invalid") pendingById.delete(id);
      return decision.status === "invalid" ? "missing" : decision.status;
    }
    if (pendingById.get(id) !== pending) return "revoked";
    pendingById.delete(id);
    if (!approve) return "denied";

    try {
      const installed = await pending.install();
      return installed.status === "ok" ? "installed" : installed.status;
    } catch {
      return "install-failed";
    }
  };

  return Object.freeze({
    list,
    prepare,
    decide,
    close() {
      if (closed) return;
      closed = true;
      pendingById.clear();
    },
  });
}
