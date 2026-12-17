// @effect-diagnostics globalFetch:off globalDate:off -- Plain Node harness that talks to the real gateway and stamps its evidence.
// @effect-diagnostics nodeBuiltinImport:off -- Real-launch harness: a throwaway base folder, the real runner and the real pinned release.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";
import { createLocalWebApp, installLocalWebRuntime } from "../LocalWebApp.ts";
import type { LocalWebManifest } from "../LocalWebManifest.ts";

// One reusable, synthetic end-to-end run for any local web app: install the pinned release, open it,
// change something through the app, turn each starter mod on and then off again, and keep evidence.
// It touches only a fresh folder under the system temp directory. Nothing personal, no accounts.
// Callers must mock "../AppTab.ts" the way LocalWebApp.test.ts does, so no window is needed.

export interface OpenApp {
  readonly origin: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly stop: () => Promise<void>;
}

export interface E2eLog {
  step: (name: string, detail?: Record<string, string | number | boolean>) => void;
}

export interface GatewayClient {
  readonly get: (path: string) => Promise<{ status: number; text: string }>;
  readonly send: (
    method: string,
    path: string,
    body?: unknown,
  ) => Promise<{ status: number; text: string }>;
  readonly fetch: (
    path: string,
  ) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;
}

export function gatewayClient(app: OpenApp): GatewayClient {
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(app.origin + path, {
      method,
      headers: {
        ...app.headers,
        // The gateway adds mods to pages only, so ask for the front page the way a browser does.
        ...(path === "/" ? { accept: "text/html" } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, text: await response.text() };
  };
  return {
    get: (path) => call("GET", path),
    send: call,
    fetch: async (path) => {
      const result = await call("GET", path);
      return {
        ok: result.status >= 200 && result.status < 300,
        status: result.status,
        json: async () => JSON.parse(result.text),
      };
    },
  };
}

// Runs a mod's page script against a stand-in document whose fetch goes to the real app. Every
// request it starts is awaited without clocks, so the result is read once the script is idle.
export async function runModScript(
  script: string,
  client: GatewayClient,
  page: Record<string, unknown> = {},
) {
  const pending: Promise<unknown>[] = [];
  const track = <T>(value: Promise<T>) => {
    pending.push(value.catch(() => undefined));
    return value;
  };
  const elements: Record<string, unknown>[] = [];
  const handlers: Record<string, () => Promise<void> | void> = {};
  const document = {
    hidden: false,
    readyState: "complete",
    body: { firstChild: null, insertBefore: () => {}, appendChild: () => {} },
    createElement: () => {
      const element: Record<string, unknown> = {
        textContent: "",
        isConnected: false,
        style: {},
        setAttribute: () => {},
        addEventListener: (type: string, handler: () => Promise<void> | void) => {
          handlers[type] = handler;
        },
      };
      elements.push(element);
      return element;
    },
    addEventListener: () => {},
    ...page,
  };
  let copied = "";
  NodeVM.runInNewContext(script, {
    document,
    fetch: (path: string) => track(client.fetch(path)),
    navigator: { clipboard: { writeText: async (text: string) => (copied = text) } },
    setInterval: () => 0,
    Promise,
    Object,
    Set,
    Error,
    String,
    encodeURIComponent,
  });
  const settle = async () => {
    for (let turn = 0; turn < 200; turn++) {
      await Promise.resolve();
      if (pending.length > 0) await Promise.allSettled(pending.splice(0));
    }
  };
  await settle();
  return {
    elements,
    copied: () => copied,
    click: async () => {
      await handlers.click?.();
      await settle();
    },
  };
}

export async function runLocalWebE2e(
  manifest: LocalWebManifest,
  scenario: (context: {
    open: () => Promise<OpenApp>;
    setMod: (id: string, enabled: boolean) => Promise<void>;
    base: string;
    log: E2eLog;
  }) => Promise<void>,
  evidenceDir = NodePath.join(NodeOS.tmpdir(), `local-web-e2e-${manifest.id}-${Date.now()}`),
) {
  const base = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), `lw-e2e-${manifest.id}-`));
  const steps: { at: string; step: string; detail?: Record<string, string | number | boolean> }[] =
    [];
  const log: E2eLog = {
    step: (step, detail) =>
      steps.push({ at: new Date().toISOString(), step, ...(detail ? { detail } : {}) }),
  };
  const controller = new AbortController();
  const app = createLocalWebApp(NodePath.join(base, manifest.id), manifest);
  const opened: OpenApp[] = [];
  let failure: unknown;
  try {
    await installLocalWebRuntime(
      manifest,
      NodePath.join(base, manifest.id),
      controller.signal,
      () => {},
    );
    log.step("installed pinned release", { version: manifest.version });
    await scenario({
      base,
      log,
      setMod: (id, enabled) => app.setMod(id, enabled),
      open: async () => {
        const server = await (
          app.tab as unknown as {
            start: (signal: AbortSignal) => Promise<{
              origin: string;
              url: string;
              guest: { headers: Record<string, string> };
              stop: () => Promise<void>;
            }>;
          }
        ).start(controller.signal);
        const entry: OpenApp = {
          origin: server.origin,
          url: server.url,
          headers: server.guest.headers,
          stop: server.stop,
        };
        opened.push(entry);
        return entry;
      },
    });
  } catch (error) {
    failure = error;
    log.step("failed", { message: error instanceof Error ? error.message : "unknown" });
  } finally {
    for (const entry of opened.reverse()) await entry.stop().catch(() => undefined);
    await (app.tab as unknown as { remove: () => Promise<void> }).remove().catch(() => undefined);
    await NodeFSP.mkdir(evidenceDir, { recursive: true });
    await NodeFSP.writeFile(
      NodePath.join(evidenceDir, "evidence.json"),
      JSON.stringify({ app: manifest.id, version: manifest.version, steps }, null, 2),
    );
    await NodeFSP.rm(base, { recursive: true, force: true });
  }
  if (failure) throw failure;
  return evidenceDir;
}
