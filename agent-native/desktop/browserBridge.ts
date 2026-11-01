import { completeBrowserGrant } from "./browserGrant.ts";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { createChromeHost } from "../chrome/host/root.ts";
import type { RuntimeHostOptions } from "../chrome/host/runtime.ts";
import type { HostSession, Result as HostResult } from "../chrome/host/transport.ts";
import {
  prepareNativeHostInstall,
  readVerifiedBootstrap,
  refreshNativeHostEndpoint,
} from "../chrome/native-host/install.ts";
import { normalizeAllowedOrigin, parseNativeRequest } from "../chrome/control/policy.ts";
import { createPairingOwner, type PairingApprovalRuntime } from "../runtime/pairing.ts";
import { snapshot, type CallerBroker, type CallerContext, type Result } from "../runtime/core.ts";

type Session = HostSession<object> & { control?(payload: unknown): Promise<HostResult<unknown>> };
type View = Readonly<{ chatPath: string; apps: readonly unknown[] }>;
type Target = Readonly<{ tabId: number; origins: readonly string[]; title: string }>;
/** Main-process only. Callbacks read verified host state, never renderer/model identity. */
export type BrowserBridgeOptions = RuntimeHostOptions &
  Readonly<{
    broker: CallerBroker;
    approvals: PairingApprovalRuntime;
    install: Readonly<{
      profileRoot: string;
      stateDirectory: string;
      extensionId: string;
      nodeExecutable: string;
      entryFile: string;
    }>;
    readView(context: CallerContext): Promise<Result<View>>;
    readSelectedTarget(context: CallerContext): Promise<Result<Target>>;
  }>;

/** One run-scoped root listener. No caller source means no host and no installation. */
export async function createDesktopBrowserBridge(options: BrowserBridgeOptions) {
  const expected = snapshot(options.expected);
  const install = Object.freeze({ ...options.install });
  const origin = `chrome-extension://${install.extensionId}/`;
  const configPath = NodePath.join(install.stateDirectory, "bootstrap.json");
  let existing = false;
  try {
    await NodeFSP.lstat(configPath);
    existing = true;
  } catch (error) {
    if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT"))
      return { status: "unavailable" as const };
  }
  try {
    if (existing) {
      const config = await readVerifiedBootstrap(configPath, origin);
      if (
        config.manifestPath !==
          NodePath.join(
            install.profileRoot,
            "NativeMessagingHosts",
            "com.agent_native.workspace_bridge.json",
          ) ||
        config.launcherPath !== NodePath.join(install.stateDirectory, "native-host")
      )
        return { status: "unavailable" as const };
    }
  } catch {
    return { status: "unavailable" as const };
  }
  let closed = false;
  let enabled = false;
  let enableGeneration = 0;
  let session: Session | undefined;
  let connection = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  const pending = new Map<string, { target: Target; expiresAt: number }>();
  const tasks = new Set<string>();
  const publish = () =>
    listeners.forEach((listener) => {
      try {
        listener();
      } catch {
        /* subscriber cannot block revocation */
      }
    });
  const secret = NodeCrypto.randomBytes(32);
  const peers = new Map([[`chrome-extension://${install.extensionId}/`, secret]]);
  const refresh = async (candidate: Session, generation: number, first: boolean) => {
    try {
      const view = await options.readView(expected);
      if (closed || generation !== connection || view.status !== "ok")
        throw new Error("Browser view unavailable");
      if (first) {
        const nonce = await candidate.begin();
        if (nonce.status !== "ok" || typeof nonce.value !== "string")
          throw new Error("Browser pairing failed");
        const paired = await candidate.accept(
          nonce.value,
          view.value.chatPath,
          Date.now() + 110_000,
        );
        if (paired.status !== "ok" || paired.value !== true)
          throw new Error("Browser pairing failed");
      }
      const result = await candidate.inventory(view.value.apps);
      if (closed || generation !== connection || result.status !== "ok" || result.value !== true)
        throw new Error("Browser inventory unavailable");
      session = candidate;
      publish();
      timer = setTimeout(() => void refresh(candidate, generation, false), 10_000);
      timer.unref();
    } catch {
      candidate.close();
      if (generation === connection) {
        session = undefined;
        tasks.clear();
        publish();
      }
    }
  };
  const started = await createChromeHost({
    ...options,
    expected,
    peers,
    onSession(candidate) {
      if (closed) {
        candidate.close();
        return;
      }
      ++connection;
      clearTimeout(timer);
      session?.close();
      session = undefined;
      tasks.clear();
      void refresh(candidate, connection, true);
    },
  });
  if (started.status !== "ok") return started;
  const host = started.value;
  if (existing) {
    try {
      await refreshNativeHostEndpoint(configPath, origin, { port: host.port, secret });
    } catch {
      await host.close();
      secret.fill(0);
      return { status: "unavailable" as const };
    }
  }
  const pairing = createPairingOwner({
    approvals: options.approvals,
    prepare: existing
      ? undefined
      : () =>
          prepareNativeHostInstall({
            ...install,
            broker: options.broker,
            credential: options.credential,
            endpoint: { port: host.port, secret },
          }),
  });
  let unsubscribe: (() => void) | undefined;
  const close = async () => {
    if (closed) return;
    closed = true;
    ++connection;
    unsubscribe?.();
    clearTimeout(timer);
    pending.clear();
    tasks.clear();
    pairing.close();
    session?.close();
    session = undefined;
    await host.close();
    secret.fill(0);
    publish();
    listeners.clear();
  };
  try {
    unsubscribe = options.source?.subscribe((affected) => {
      try {
        if (affected(expected)) void close();
      } catch {
        void close();
      }
    });
  } catch {
    await close();
    return { status: "unavailable" as const };
  }
  const state = () =>
    closed
      ? { status: "unavailable" as const }
      : {
          status: "available" as const,
          enabled,
          extensionStatus: session
            ? enabled
              ? ("connected" as const)
              : ("read-only" as const)
            : ("unavailable" as const),
        };
  return {
    status: "ok" as const,
    value: Object.freeze({
      pairing,
      getState: async () => state(),
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      async setEnabled(value: boolean) {
        if (closed || typeof value !== "boolean") return state();
        enabled = value;
        ++enableGeneration;
        if (!value) {
          pending.clear();
          tasks.clear();
          const result = await session?.control?.({ type: "stop" });
          if (result && result.status !== "ok") {
            session?.close();
            session = undefined;
          }
        }
        publish();
        return state();
      },
      async requestControl() {
        const generation = enableGeneration;
        const candidate = session;
        if (closed || !enabled || !session?.control) return { status: "unavailable" as const };
        const result = await options.readSelectedTarget(expected);
        if (result.status !== "ok") return result;
        const target = result.value;
        if (
          !Number.isSafeInteger(target.tabId) ||
          target.tabId <= 0 ||
          !target.origins.length ||
          target.origins.length > 32 ||
          typeof target.title !== "string" ||
          target.title.length > 512
        )
          return { status: "invalid" as const };
        let origins: string[];
        try {
          origins = target.origins.map(normalizeAllowedOrigin);
        } catch {
          return { status: "invalid" as const };
        }
        const approval = await options.broker.request(options.credential, "chrome.control");
        if (approval.status !== "ok") return approval;
        if (JSON.stringify(approval.value.context) !== JSON.stringify(expected))
          return { status: "revoked" as const };
        if (
          closed ||
          !enabled ||
          enableGeneration !== generation ||
          session !== candidate ||
          !session?.control
        )
          return { status: "revoked" as const };
        for (const [id, entry] of pending) if (entry.expiresAt <= Date.now()) pending.delete(id);
        if (pending.size >= 100) return { status: "unavailable" as const };
        pending.set(approval.value.id, {
          target: Object.freeze({ ...target, origins: Object.freeze(origins) }),
          expiresAt: approval.value.expiresAt,
        });
        return approval;
      },
      approvalTarget(id: string) {
        const entry = pending.get(id);
        return entry && entry.expiresAt > Date.now() ? entry.target : undefined;
      },
      async grantControl(approvalId: string) {
        const generation = enableGeneration;
        const entry = pending.get(approvalId);
        pending.delete(approvalId);
        const candidate = session;
        if (closed || !enabled || !entry || entry.expiresAt <= Date.now() || !candidate?.control)
          return { status: "unavailable" as const };
        const taskId = NodeCrypto.randomUUID();
        const outcome = await completeBrowserGrant({
          broker: options.broker,
          credential: options.credential,
          approvalId,
          taskId,
          current: () =>
            !closed && enabled && enableGeneration === generation && session === candidate,
          grant: async () => {
            const result = await candidate.control!({
              type: "grant",
              taskId,
              tabId: entry.target.tabId,
              origins: entry.target.origins,
              expiresAt: Date.now() + 110_000,
            });
            if (result.status !== "ok") throw new Error("Browser control unavailable");
          },
          rollback: () => {
            tasks.delete(taskId);
            candidate.close();
          },
        });
        if (outcome.status === "ok") tasks.add(taskId);
        return outcome;
      },
      async command(input: unknown) {
        let request;
        try {
          request = parseNativeRequest(input);
        } catch {
          return { status: "invalid" as const };
        }
        if (closed || !enabled || !tasks.has(request.taskId) || !session?.control)
          return { status: "unavailable" as const };
        return session.control({ type: "command", request });
      },
      close,
    }),
  };
}
