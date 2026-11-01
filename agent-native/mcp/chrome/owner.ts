import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { CallerBroker, CallerContext } from "../../runtime/core.ts";
import { createChromeClient } from "./client.ts";
import {
  CHROME_MCP_VERSION,
  createChromeToolkit,
  type ChromeOperation,
  type ChromeTool,
} from "./toolkit.ts";

type Client = ReturnType<typeof createChromeClient>;
type Toolkit = NonNullable<ReturnType<typeof createChromeToolkit>>;
type State = "off" | "enabling" | "on";
const requiredTools = [
  "list_pages",
  "take_snapshot",
  "take_screenshot",
  "click",
  "fill",
  "press_key",
  "navigate_page",
] as const;
/** The path comes from trusted installation configuration, never an MCP argument. */
async function launchManagedChrome(packageDirectory: string): Promise<Client> {
  if (!NodePath.isAbsolute(packageDirectory)) throw new Error("Invalid managed package path");
  const root = await NodeFSP.realpath(packageDirectory);
  const manifest: unknown = JSON.parse(
    await NodeFSP.readFile(NodePath.join(root, "package.json"), "utf8"),
  );
  if (
    !manifest ||
    typeof manifest !== "object" ||
    !("name" in manifest) ||
    manifest.name !== "chrome-devtools-mcp" ||
    !("version" in manifest) ||
    manifest.version !== CHROME_MCP_VERSION
  )
    throw new Error("Invalid managed Chrome package");
  const cli = await NodeFSP.realpath(NodePath.join(root, "build/src/bin/chrome-devtools-mcp.js"));
  if (!cli.startsWith(root + NodePath.sep)) throw new Error("Invalid managed Chrome executable");
  return createChromeClient({ executable: process.execPath, args: [cli, "--autoConnect"] });
}
export function createChromeOwner(options: {
  broker?: CallerBroker;
  policy?: (
    context: CallerContext,
    operation: ChromeOperation,
    signal: AbortSignal,
  ) => Promise<boolean>;
  packageDirectory?: string;
  launch?: () => Promise<Client>;
  onToolsChanged?: (enabled: boolean) => Promise<boolean>;
}) {
  let state: State = "off",
    generation = 0,
    current: Toolkit | undefined,
    starting: Client | undefined,
    failure: "startup" | "registration" | "unavailable" | undefined;
  const listeners = new Set<(state: State) => void>();
  let changes: Promise<void> = Promise.resolve();
  const notify = (enabled: boolean): Promise<boolean> => {
    const next = changes.then(
      () => options.onToolsChanged?.(enabled) ?? false,
      () => false,
    );
    changes = next.then(
      () => {},
      () => {},
    );
    return next;
  };
  const publish = (next: State) => {
    state = next;
    for (const listener of listeners) {
      try {
        listener(state);
      } catch {
        /* Observers cannot alter lifecycle transitions. */
      }
    }
  };
  const unavailable = { status: "unavailable" as const };
  const invoke = async <T>(
    fn: (toolkit: Toolkit) => Promise<T>,
  ): Promise<T | typeof unavailable> => {
    const instance = current,
      started = generation;
    if (state !== "on" || !instance) return unavailable;
    try {
      const result = await fn(instance);
      return state === "on" && current === instance && generation === started
        ? result
        : unavailable;
    } catch {
      return unavailable;
    }
  };
  const toolkit = {
    request: (credential: string, tool: ChromeTool, input: unknown) =>
      invoke((t) => t.request(credential, tool, input)),
    execute: (credential: string, tool: ChromeTool, approvalId: string, input: unknown) =>
      invoke((t) => t.execute(credential, tool, approvalId, input)),
    approvalDetails: (id: string) => (state === "on" ? current?.approvalDetails(id) : undefined),
  };
  return {
    toolkit,
    state: () => state,
    failure: () => failure,
    // Used only while rebuilding registration; the request facade stays unavailable until acknowledgement.
    registrationEnabled: () => state !== "off",
    subscribe(listener: (state: State) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async setEnabled(enabled: boolean): Promise<boolean> {
      const turn = ++generation;
      failure = undefined;
      const old = current;
      starting?.close();
      starting = undefined;
      current = undefined;
      old?.close();
      publish("off");
      if (!enabled) {
        try {
          return (await notify(false)) === true;
        } catch {
          return false;
        }
      }
      if (
        !options.broker ||
        !options.policy ||
        !options.onToolsChanged ||
        (!options.launch && !options.packageDirectory)
      ) {
        failure = "unavailable";
        return false;
      }
      let client: Client;
      try {
        client = await (options.launch
          ? options.launch()
          : launchManagedChrome(options.packageDirectory!));
      } catch {
        if (turn === generation) failure = "startup";
        return false;
      }
      if (turn !== generation) {
        client.close();
        return false;
      }
      starting = client;
      try {
        const available = await client.listTools();
        if (!requiredTools.every((name) => available.includes(name)))
          throw new Error("Missing Chrome tools");
      } catch {
        if (starting === client) starting = undefined;
        if (turn === generation) failure = "startup";
        client.close();
        return false;
      }
      if (starting === client) starting = undefined;
      if (turn !== generation) {
        client.close();
        return false;
      }
      const instance = createChromeToolkit({
        enabled: true,
        broker: options.broker,
        policy: options.policy,
        client,
      });
      if (!instance) {
        client.close();
        return false;
      }
      current = instance;
      publish("enabling");
      let acknowledged = false;
      try {
        acknowledged = await notify(true);
      } catch {
        /* disabled below */
      }
      if (turn !== generation) {
        instance.close();
        return false;
      }
      if (!acknowledged) {
        failure = "registration";
        current = undefined;
        instance.close();
        publish("off");
        try {
          await notify(false);
        } catch {
          /* unavailable */
        }
        return false;
      }
      publish("on");
      return true;
    },
  };
}
