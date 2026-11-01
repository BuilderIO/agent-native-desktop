// @effect-diagnostics globalDate:off globalTimers:off - The native transport is an imperative Electron boundary with run-scoped leases.
// @effect-diagnostics nodeBuiltinImport:off - Desktop main owns native process identity and authenticated guest sessions.
import { createCompanionIngress } from "./CompanionIngress.ts";
import * as Electron from "electron";
import * as NodePath from "node:path";
import * as NodeFSP from "node:fs/promises";
import * as NodeCrypto from "node:crypto";
import { createChromeHost } from "@agent-native/chrome/host";
import { prepareNativeHostInstall } from "@agent-native/chrome/install";
import { extensionId } from "@agent-native/chrome/installation";
import { appAuthOrigin } from "@agent-native/shell/authPolicy";
import { createHostedExecution, type HostedTarget } from "@agent-native/runtime/hosted";
import type { Result } from "@agent-native/runtime/core";
import { compiledNativeApps } from "@agent-native/native/server";
import { createComputerHandlers, createPidTransport } from "@agent-native/native/computer";

const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length <= 512;

export function createDesktopHostedExecution(options: {
  getWindow(): Electron.BrowserWindow | null;
  resourcesPath: string;
  stateDir: string;
}) {
  let generation = 0;
  const watched = new Map<Electron.Session, () => void>();
  const contents = new Map<Electron.WebContents, () => void>();
  let closed = false;
  const chromeHosts = new Set<{ close(): Promise<void> }>();
  let computer: ReturnType<typeof createPidTransport> | undefined;
  const bundlePath = NodePath.resolve(process.execPath, "../../..");
  const targetKey = `desktop:${process.pid}`;
  const invalidate = () => {
    for (const lease of chromeHosts) void lease.close();
    chromeHosts.clear();
    generation++;
    host.invalidate();
    computer?.close();
    computer = undefined;
  };
  const target = async (): Promise<Result<HostedTarget>> => {
    const main = options.getWindow();
    if (closed || !main || main.isDestroyed()) return { status: "unavailable" };
    const candidates = Electron.webContents.getAllWebContents().filter((w) => {
      if (w.isDestroyed() || w.getType() !== "webview" || w.hostWebContents !== main.webContents)
        return false;
      try {
        return new URL(w.getURL()).origin === appAuthOrigin(w.session);
      } catch {
        return false;
      }
    });
    if (candidates.length !== 1) return { status: "unavailable" };
    const guest = candidates[0]!;
    const authority = appAuthOrigin(guest.session)!;
    if (!authority.startsWith("https://")) return { status: "unauthenticated" };
    if (!watched.has(guest.session)) {
      const change = (_event: Electron.Event, cookie: Electron.Cookie) => {
        if (cookie.httpOnly) invalidate();
      };
      guest.session.cookies.on("changed", change);
      watched.set(guest.session, () => guest.session.cookies.off("changed", change));
    }
    if (!contents.has(guest)) {
      guest.once("destroyed", invalidate);
      contents.set(guest, () => guest.off("destroyed", invalidate));
    }
    const before = generation;
    try {
      const response = await guest.session.fetch(
        new URL("/_agent-native/auth/session", authority).href,
        {
          credentials: "include",
          redirect: "error",
          cache: "no-store",
          signal: AbortSignal.timeout(5000),
        },
      );
      if (!response.ok) return { status: "unauthenticated" };
      const text = await response.text();
      if (text.length > 65536) return { status: "invalid" };
      const value: unknown = JSON.parse(text);
      if (!object(value) || !id(value.email) || !id(value.userId ?? value.authUserId))
        return { status: "unauthenticated" };
      if (value.orgId !== null && value.orgId !== undefined && !id(value.orgId))
        return { status: "invalid" };
      const cookies = await guest.session.cookies.get({ url: authority });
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
        guest.isDestroyed() ||
        before !== generation ||
        guest.hostWebContents !== main.webContents ||
        new URL(guest.getURL()).origin !== authority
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
      if (
        signal.aborted ||
        current.status !== "ok" ||
        context.target !== "desktop" ||
        context.identity.principalId !== current.value.principalId ||
        context.identity.epoch !== current.value.epoch ||
        context.identity.revocation !== current.value.generation ||
        context.connection.authority !== current.value.authority ||
        context.connection.workspaceId !== current.value.workspaceId
      )
        throw new Error("Native target revoked");
      return { app: targetKey, scopeVersion: context.generation };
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
  const host = createHostedExecution({
    target,
    handlers: { ...handlers, "clips.record@1": (context, signal) => companion(context, signal) },
    compiledApps: compiledNativeApps,
    async preparePairing(credential, context, runtime) {
      const previous = Array.from(chromeHosts);
      const secret = NodeCrypto.randomBytes(32);
      const created = await createChromeHost({
        source: host.source,
        credential,
        expected: context,
        peers: new Map([[`chrome-extension://${extensionId}/`, secret]]),
        onSession(session) {
          void (async () => {
            const nonce = await session.begin();
            if (nonce.status !== "ok" || typeof nonce.value !== "string") return session.close();
            const accepted = await session.accept(nonce.value, "/", Date.now() + 90000);
            if (accepted.status !== "ok" || accepted.value !== true) return session.close();
            await session.inventory([
              {
                id: "workspace",
                name: "Workspace",
                firstParty: true,
                chromeSurface: { path: "/", capabilities: [] },
              },
            ]);
          })().catch(() => session.close());
        },
      });
      if (created.status !== "ok") return created;
      chromeHosts.add(created.value);
      const timer = setTimeout(() => {
        chromeHosts.delete(created.value);
        void created.value.close();
      }, 120000);
      timer.unref();
      const pending = await prepareNativeHostInstall({
        renew: true,
        broker: runtime.broker,
        credential,
        profileRoot: NodePath.join(options.stateDir, "chrome-profile"),
        stateDirectory: NodePath.join(options.stateDir, "chrome-installation"),
        extensionId,
        nodeExecutable: process.execPath,
        entryFile: NodePath.join(options.resourcesPath, "native/bundled-main.cjs"),
        endpoint: { port: created.value.port, secret },
      });
      if (pending.status !== "ok") {
        clearTimeout(timer);
        chromeHosts.delete(created.value);
        await created.value.close();
      }
      if (pending.status !== "ok") return pending;
      return {
        status: "ok" as const,
        value: Object.freeze({
          ...pending.value,
          async install() {
            const result = await pending.value.install();
            if (result.status === "ok")
              for (const lease of previous) {
                chromeHosts.delete(lease);
                await lease.close();
              }
            return result;
          },
        }),
      };
    },
  });
  return {
    ...host,
    close() {
      if (closed) return;
      closed = true;
      for (const stop of watched.values()) stop();
      for (const stop of contents.values()) stop();
      computer?.close();
      for (const lease of chromeHosts) void lease.close();
      chromeHosts.clear();
      host.close();
    },
  };
}
