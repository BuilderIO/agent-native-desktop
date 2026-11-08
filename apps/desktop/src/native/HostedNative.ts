// @effect-diagnostics globalDate:off globalTimers:off - The native transport is an imperative Electron boundary with run-scoped leases.
// @effect-diagnostics nodeBuiltinImport:off - Desktop main owns native process identity and authenticated guest sessions.
import { createCompanionIngress } from "./CompanionIngress.ts";
import type { BuilderAuthLaunchClassification } from "./BuilderAuthBackground.ts";
import { createBuilderAuthBroker, type InheritedDescriptorStream } from "./BuilderAuthBrokerV3.ts";
import { createBuilderAuthHostRoute } from "./BuilderAuthHostRouteV3.ts";
import { chromeProfileRoot } from "./ChromeProfileRoot.ts";
import * as Electron from "electron";
import * as NodePath from "node:path";
import * as NodeFSP from "node:fs/promises";
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";
import { createDesktopBrowserBridge } from "@agent-native/chrome/desktop";
import { extensionId } from "@agent-native/chrome/installation";
import { appAuthOrigin } from "@agent-native/shell/authPolicy";
import { createHostedExecution, type HostedTarget } from "@agent-native/runtime/hosted";
import type { CallerContext, Result } from "@agent-native/runtime/core";
import { compiledNativeApps } from "@agent-native/native/server";
import { createComputerHandlers, createPidTransport } from "@agent-native/native/computer";
import { parseBuilderCliAuthMint } from "@t3tools/shared/builderAuthMint";

const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 512;

export function createDesktopHostedExecution(options: {
  getWindow(): Electron.BrowserWindow | null;
  resourcesPath: string;
  stateDir: string;
  /**
   * Only the QA composition root supplies this; absent on every product launch. `leaseId` and
   * `stream` are optional so a half-configured QA launch reaches the route as a terminal refusal
   * instead of being silently treated as a product launch.
   */
  builderAuth?: {
    readonly classification: BuilderAuthLaunchClassification;
    readonly leaseId?: string;
    readonly stream?: InheritedDescriptorStream;
  };
}) {
  let generation = 0;
  let computerGeneration = 0;
  let binding:
    | { main: Electron.BrowserWindow; session: Electron.Session; authority: string }
    | undefined;
  let mainCleanup: (() => void) | undefined;
  const watched = new Map<Electron.Session, () => void>();
  const contents = new Map<Electron.WebContents, () => void>();
  let closed = false;
  type ChromeOwner = Extract<
    Awaited<ReturnType<typeof createDesktopBrowserBridge>>,
    { status: "ok" }
  >["value"];
  const chromeOwners = new Map<string, ChromeOwner>();
  let scopedChromeEnabled = false;
  const startingChrome = new Map<string, Promise<Result<ChromeOwner>>>();
  let computer: ReturnType<typeof createPidTransport> | undefined;
  const bundlePath = NodePath.resolve(process.execPath, "../../..");
  const targetKey = `desktop:${process.pid}`;
  const invalidate = () => {
    for (const owner of chromeOwners.values()) void owner.close();
    chromeOwners.clear();
    generation++;
    host.invalidate();
    computer?.close();
    computer = undefined;
  };
  const closeComputer = () => {
    computerGeneration++;
    computer?.close();
    computer = undefined;
  };
  const bindGuest = (main: Electron.BrowserWindow, guest: Electron.WebContents) => {
    if (
      guest.isDestroyed() ||
      guest.getType() !== "webview" ||
      guest.hostWebContents !== main.webContents
    )
      return;
    const authority = appAuthOrigin(guest.session);
    if (!authority || !authority.startsWith("https://")) return;
    if (
      binding &&
      (binding.main !== main ||
        binding.session !== guest.session ||
        binding.authority !== authority)
    )
      invalidate();
    if (
      !binding ||
      binding.main !== main ||
      binding.session !== guest.session ||
      binding.authority !== authority
    )
      binding = { main, session: guest.session, authority };
    if (!watched.has(guest.session)) {
      const session = guest.session;
      const change = (_event: Electron.Event, cookie: Electron.Cookie) => {
        if (cookie.httpOnly && binding?.session === session) invalidate();
      };
      session.cookies.on("changed", change);
      watched.set(session, () => session.cookies.off("changed", change));
    }
    if (!contents.has(guest)) {
      const destroyed = () => {
        closeComputer();
        contents.delete(guest);
      };
      guest.once("destroyed", destroyed);
      contents.set(guest, () => guest.off("destroyed", destroyed));
    }
  };
  const observeMain = (main: Electron.BrowserWindow) => {
    if (binding && binding.main !== main) {
      invalidate();
      binding = undefined;
    }
    if (observedMain === main) return;
    mainCleanup?.();
    observedMain = main;
    const attached = (_event: Electron.Event, guest: Electron.WebContents) =>
      bindGuest(main, guest);
    const destroyed = () => {
      if (observedMain === main) {
        invalidate();
        binding = undefined;
        observedMain = undefined;
      }
    };
    main.webContents.on("did-attach-webview", attached);
    main.webContents.once("destroyed", destroyed);
    mainCleanup = () => {
      main.webContents.off("did-attach-webview", attached);
      main.webContents.off("destroyed", destroyed);
    };
  };
  let observedMain: Electron.BrowserWindow | undefined;
  const liveGuest = (main: Electron.BrowserWindow) =>
    Electron.webContents.getAllWebContents().filter((w) => {
      if (w.isDestroyed() || w.getType() !== "webview" || w.hostWebContents !== main.webContents)
        return false;
      try {
        return new URL(w.getURL()).origin === appAuthOrigin(w.session);
      } catch {
        return false;
      }
    });
  const target = async (): Promise<Result<HostedTarget>> => {
    const main = options.getWindow();
    if (closed || !main || main.isDestroyed()) {
      if (binding) {
        invalidate();
        binding = undefined;
      }
      return { status: "unavailable" };
    }
    observeMain(main);
    const candidates = liveGuest(main);
    if (candidates.length > 1) return { status: "unavailable" };
    // Once attachment establishes a binding, an older still-visible guest cannot replace it.
    if (!binding && candidates.length === 1) bindGuest(main, candidates[0]!);
    const current = binding;
    if (!current || current.main !== main) return { status: "unavailable" };
    const { session, authority } = current;
    const before = generation;
    try {
      const response = await session.fetch(new URL("/_agent-native/auth/session", authority).href, {
        credentials: "include",
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return { status: "unauthenticated" };
      const text = await response.text();
      if (text.length > 65536) return { status: "invalid" };
      const value: unknown = JSON.parse(text);
      if (!object(value) || !id(value.email) || !id(value.userId ?? value.authUserId))
        return { status: "unauthenticated" };
      if (value.orgId !== null && value.orgId !== undefined && !id(value.orgId))
        return { status: "invalid" };
      const cookies = await session.cookies.get({ url: authority });
      const epoch = NodeCrypto.createHash("sha256")
        .update(
          JSON.stringify(
            cookies
              .filter((c) => c.httpOnly)
              .map((c) => [c.name, c.domain, c.path, c.value])
              .sort(),
          ),
        )
        .digest("hex");
      if (
        closed ||
        before !== generation ||
        options.getWindow() !== main ||
        main.isDestroyed() ||
        binding !== current
      )
        return { status: "revoked" };
      const principalId = String(value.userId ?? value.authUserId);
      return {
        status: "ok",
        value: {
          authority,
          workspaceId: id(value.orgId) ? value.orgId : `personal:${principalId}`,
          principalId,
          epoch,
          target: "desktop",
          generation: String(generation),
        },
      };
    } catch {
      return { status: "unavailable" };
    }
  };
  const handlers = createComputerHandlers({
    transport: {
      async call(name, args, signal) {
        if (!computer) {
          const plist = await NodeFSP.readFile(
            NodePath.join(bundlePath, "Contents/Info.plist"),
            "utf8",
          );
          const bundleId = /<key>CFBundleIdentifier<\/key>\s*<string>([^<]+)<\/string>/.exec(
            plist,
          )?.[1];
          if (!bundleId) throw new Error("Native target identity unavailable");
          computer = createPidTransport({
            executable: NodePath.join(options.resourcesPath, "native/agent-native-computer-helper"),
            identity: { pid: process.pid, bundleId, bundlePath, targetKey },
          });
        }
        return computer.call(name, args, signal);
      },
      close() {
        computer?.close();
        computer = undefined;
      },
    },
    async policy(context, _operation, signal) {
      const current = await target();
      const main = options.getWindow();
      const guests = main && !main.isDestroyed() ? liveGuest(main) : [];
      if (
        signal.aborted ||
        !main ||
        !binding ||
        guests.length !== 1 ||
        guests[0]!.session !== binding.session ||
        (() => {
          try {
            return new URL(main.webContents.getURL()).hash.startsWith("#/settings");
          } catch {
            return true;
          }
        })() ||
        current.status !== "ok" ||
        context.target !== "desktop" ||
        context.identity.principalId !== current.value.principalId ||
        context.identity.epoch !== current.value.epoch ||
        context.identity.revocation !== current.value.generation ||
        context.connection.authority !== current.value.authority ||
        context.connection.workspaceId !== current.value.workspaceId
      )
        throw new Error("Native target revoked");
      return { app: targetKey, scopeVersion: `${context.generation}:${computerGeneration}` };
    },
  });
  const companion = createCompanionIngress({
    resourcesPath: options.resourcesPath,
    getWindow: options.getWindow,
    async isCurrent(context) {
      const current = await target();
      return (
        current.status === "ok" &&
        context.target === "desktop" &&
        context.connection.authority === current.value.authority &&
        context.connection.workspaceId === current.value.workspaceId &&
        context.identity.principalId === current.value.principalId &&
        context.identity.epoch === current.value.epoch &&
        context.identity.revocation === current.value.generation
      );
    },
  });
  const chromeOwner = async (
    credential: string,
    expected: CallerContext,
  ): Promise<Result<ChromeOwner>> => {
    // oxlint-disable-next-line t3code/no-global-process-runtime -- This imperative Electron boundary owns the host OS identity.
    const platform = NodeOS.platform();
    const profileRoot = chromeProfileRoot({
      platform,
      appData: Electron.app.getPath("appData"),
      stateDir: options.stateDir,
      argv: process.argv,
    });
    if (!profileRoot) return { status: "unavailable" };
    const pending = startingChrome.get(credential);
    if (pending) return pending;
    const current = chromeOwners.get(credential);
    if (current && (await current.getState()).status === "available")
      return { status: "ok", value: current };
    if (current) chromeOwners.delete(credential);
    for (const [key, owner] of chromeOwners) {
      if ((await owner.getState()).status === "unavailable") chromeOwners.delete(key);
    }
    if (chromeOwners.size || startingChrome.size) return { status: "unavailable" };
    const creating = (async (): Promise<Result<ChromeOwner>> => {
      const result = await createDesktopBrowserBridge({
        source: host.source,
        credential,
        expected,
        broker: host.runtime.broker,
        approvals: host.runtime.approvals,
        install: {
          profileRoot,
          stateDirectory: NodePath.join(options.stateDir, "chrome-installation"),
          extensionId,
          nodeExecutable: process.execPath,
          entryFile: NodePath.join(options.resourcesPath, "native/bundled-main.cjs"),
        },
        async readView(context) {
          const verified = await host.source.resolve(credential);
          if (
            verified.status !== "ok" ||
            JSON.stringify(verified.value) !== JSON.stringify(context)
          )
            return { status: "revoked" as const };
          return {
            status: "ok" as const,
            value: {
              chatPath: "/",
              apps: [
                {
                  id: "workspace",
                  name: "Workspace",
                  firstParty: true,
                  chromeSurface: { path: "/", capabilities: [] },
                },
              ],
            },
          };
        },
      });
      if (result.status !== "ok") return result;
      const verified = await host.source.resolve(credential);
      if (
        closed ||
        verified.status !== "ok" ||
        JSON.stringify(verified.value) !== JSON.stringify(expected)
      ) {
        await result.value.close();
        return { status: "revoked" };
      }
      chromeOwners.set(credential, result.value);
      await result.value.setEnabled(scopedChromeEnabled);
      return result;
    })();
    startingChrome.set(credential, creating);
    try {
      return await creating;
    } finally {
      startingChrome.delete(credential);
    }
  };
  const builderAuth =
    options.builderAuth?.classification.kind === "qa-background" ? options.builderAuth : undefined;
  const builderAuthRoute =
    builderAuth === undefined
      ? undefined
      : createBuilderAuthHostRoute({
          classify: () => builderAuth.classification,
          validateMint: parseBuilderCliAuthMint,
          // The measurement lease is attested by the QA launcher over the private descriptor pair,
          // never by this process's signed-in Labs session or native app target.
          broker:
            builderAuth.stream === undefined
              ? undefined
              : createBuilderAuthBroker({ stream: builderAuth.stream }),
          leaseId: builderAuth.leaseId,
        });
  const host = createHostedExecution({
    target,
    handlers: { ...handlers, "clips.record@1": (context, signal) => companion(context, signal) },
    compiledApps: compiledNativeApps,
    ...(builderAuthRoute === undefined
      ? {}
      : {
          builderAuth: {
            route: (
              mint: Readonly<{ authUrl: string; callbackUrl: string }>,
              signal: AbortSignal,
            ) => builderAuthRoute.route(mint, signal),
            release: (targetId: string, signal: AbortSignal) =>
              builderAuthRoute.release(targetId, signal),
            dispose: () => builderAuthRoute.dispose(),
          },
        }),
    scopedChrome: {
      async request(credential, context) {
        const owner = await chromeOwner(credential, context);
        return owner.status === "ok" ? owner.value.requestControl() : owner;
      },
      async grant(credential, approvalId) {
        const owner = chromeOwners.get(credential);
        return owner ? owner.grantControl(approvalId) : { status: "unavailable" };
      },
      async command(credential, input) {
        const owner = chromeOwners.get(credential);
        return owner ? owner.command(input) : { status: "unavailable" };
      },
      approvalTarget(id) {
        for (const owner of chromeOwners.values()) {
          const target = owner.approvalTarget(id);
          if (target) return target;
        }
        return undefined;
      },
    },
    async preparePairing(credential, context) {
      const owner = await chromeOwner(credential, context);
      if (owner.status !== "ok") return owner;
      return owner.value.prepareInstall ? owner.value.prepareInstall() : { status: "unavailable" };
    },
  });
  return {
    ...host,
    browserSettings: {
      async getState() {
        return { status: "unavailable" as const };
      },
      async setEnabled(_enabled: boolean) {
        return { status: "unavailable" as const };
      },
    },
    scopedBrowserSettings: {
      async getState() {
        if (closed) return { status: "unavailable" as const };
        const owner = chromeOwners.values().next().value;
        const state = owner ? await owner.getState() : undefined;
        return {
          status: "available" as const,
          enabled: scopedChromeEnabled,
          extensionStatus:
            state?.status === "available" ? state.extensionStatus : ("unavailable" as const),
        };
      },
      async setEnabled(enabled: boolean) {
        if (closed || typeof enabled !== "boolean") return { status: "unavailable" as const };
        scopedChromeEnabled = enabled;
        await Promise.all([...chromeOwners.values()].map((owner) => owner.setEnabled(enabled)));
        return this.getState();
      },
    },
    /**
     * Closes every owned background target and reports what it could not confirm. The composition
     * root awaits this before it closes the launcher stream, so a close is never cut short.
     */
    builderAuthCleanup() {
      return builderAuthRoute?.dispose() ?? Promise.resolve({ failed: [] as readonly string[] });
    },
    /** Clears the persistent cleanup report only when the caller echoes exactly what it saw. */
    consumeBuilderAuthCleanup(observed: readonly string[]) {
      return builderAuthRoute?.consumeCleanupFailures(observed) ?? { status: "mismatch" as const };
    },
    close() {
      if (closed) return;
      closed = true;
      // The composition root awaits `builderAuthCleanup` before closing launcher descriptors.
      // Repeated hardened disposal preserves the same outstanding cleanup report.
      mainCleanup?.();
      for (const stop of watched.values()) stop();
      for (const stop of contents.values()) stop();
      computer?.close();
      for (const owner of chromeOwners.values()) void owner.close();
      chromeOwners.clear();
      host.close();
    },
  };
}
