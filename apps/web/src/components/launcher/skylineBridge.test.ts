import type { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  attachSkylineBridge,
  isSkylineUrl,
  SKYLINE_ID,
  type SkylineDeps,
  type SkylineMentionTarget,
} from "./skylineBridge";

const ENV = "env-test" as EnvironmentId;
const PROVIDER = "claudeAgent" as ProviderInstanceId;
const ORIGIN = "app://skyline.artcraft.invalid";
const URL = ORIGIN + "/";
const SECRET_CHAT = "Dinner plans with Dana, call 555-0100";

function setup(overrides: Partial<SkylineDeps> = {}, recipients = true) {
  const listeners: ((event: unknown) => void)[] = [];
  vi.stubGlobal("window", {
    location: { protocol: "app:" },
    addEventListener: (_type: string, listener: (event: unknown) => void) =>
      listeners.push(listener),
  });
  const posted: { message: unknown; ports: MessagePort[] }[] = [];
  const guest = {
    postMessage: (message: unknown, _origin: string, ports: MessagePort[] = []) =>
      posted.push({ message, ports }),
  } as unknown as Window;
  const delivered: unknown[] = [];
  let notify = () => {};
  const sendReply: { current?: (text: string) => void } = {};
  const target: SkylineMentionTarget = {
    editorRecipients: recipients
      ? [
          { handle: "editor-codex", name: "Codex", editorProvider: "codex" as ProviderInstanceId },
          { handle: "editor-claude", name: "Claude", editorProvider: PROVIDER },
        ]
      : [],
    deliver: async (appId, appKey, mention) => {
      delivered.push({ appId, appKey, mention });
      sendReply.current = mention.response.send;
      return true;
    },
  };
  let counter = 0;
  const deps: SkylineDeps = {
    environment: () => ENV,
    roster: () => target,
    subscribe: (listener) => {
      notify = listener;
      return () => {};
    },
    newId: () => "id-" + ++counter,
    ...overrides,
  };
  const disconnect = attachSkylineBridge(guest, URL, () => true, deps)!;
  const ready = () =>
    listeners.forEach((listener) =>
      listener({ source: guest, origin: ORIGIN, data: { channel: "agent-native:telegram-ready" } }),
    );
  const received: unknown[] = [];
  const connect = () => {
    ready();
    const port = posted.find((entry) => entry.ports.length)!.ports[0]!;
    port.onmessage = ({ data }) => received.push(data);
    return port;
  };
  return { posted, delivered, received, connect, notify: () => notify(), sendReply, disconnect };
}

// A round trip over a second channel drains every message queued before it
const flush = () =>
  new Promise<void>((resolve) => {
    const drain = new MessageChannel();
    drain.port1.onmessage = () => {
      drain.port1.close();
      resolve();
    };
    drain.port2.postMessage(null);
  });

beforeEach(() => vi.unstubAllGlobals());
afterEach(() => vi.unstubAllGlobals());

describe("skylineBridge", () => {
  it("serves only the Skyline package origin", () => {
    vi.stubGlobal("window", { location: { protocol: "app:" } });
    expect(isSkylineUrl(SKYLINE_ID, URL)).toBe(true);
    expect(isSkylineUrl("figcraft", URL)).toBe(false);
    expect(isSkylineUrl(SKYLINE_ID, "app://figcraft.artcraft.invalid/")).toBe(false);
    expect(isSkylineUrl(SKYLINE_ID, "https://skyline.artcraft.invalid/")).toBe(false);
  });

  it("probes the guest, then hands one port only to a ready message from that guest", () => {
    const { posted, connect } = setup();
    expect(posted).toHaveLength(1);
    expect(posted[0]!.message).toEqual({ channel: "agent-native:telegram-probe" });
    expect(posted[0]!.ports).toHaveLength(0);
    connect();
    expect(posted[1]!.message).toEqual({ channel: "agent-native:telegram" });
    expect(posted[1]!.ports).toHaveLength(1);
  });

  it("reports availability only while a Claude recipient is connected", async () => {
    const withClaude = setup();
    withClaude.connect();
    await flush();
    expect(withClaude.received).toEqual([{ type: "availability", available: true }]);
    const without = setup({}, false);
    without.connect();
    await flush();
    expect(without.received).toEqual([{ type: "availability", available: false }]);
  });

  it("delivers a fresh request with nothing but the prompt and a fixed discussion label", async () => {
    const { delivered, connect, received, sendReply } = setup();
    const port = connect();
    port.postMessage({ type: "request", id: "r1", prompt: "  Draft a polite no  " });
    await flush();
    expect(delivered).toHaveLength(1);
    const { appId, appKey, mention } = delivered[0] as {
      appId: string;
      appKey: string;
      mention: Record<string, unknown>;
    };
    expect(appId).toBe("skyline");
    expect(appKey).toBe("editor:skyline");
    expect(Object.keys(mention).sort()).toEqual([
      "deliveryId",
      "editorProvider",
      "handle",
      "prompt",
      "response",
      "source",
    ]);
    expect(mention).toMatchObject({
      handle: "editor-claude",
      editorProvider: PROVIDER,
      prompt: "Draft a polite no",
      source: { label: "Private Claude" },
    });
    expect(JSON.stringify(mention)).not.toContain(SECRET_CHAT);
    sendReply.current!("Thanks, but I can't make it.");
    await flush();
    expect(received.at(-1)).toEqual({
      type: "reply",
      id: "r1",
      text: "Thanks, but I can't make it.",
    });
  });

  it("ignores guest-supplied recipients, labels, sources and selections", async () => {
    const { delivered, connect } = setup();
    const port = connect();
    port.postMessage({
      type: "request",
      id: "r2",
      prompt: "hello",
      handle: "editor-codex",
      editorProvider: "codex",
      source: { conversationId: "dm:" + SECRET_CHAT, label: SECRET_CHAT },
      selection: { title: SECRET_CHAT },
      chat: { title: SECRET_CHAT },
    });
    await flush();
    const text = JSON.stringify((delivered[0] as { mention: unknown }).mention);
    expect(text).toContain("editor-claude");
    expect(text).not.toContain("editor-codex");
    expect(text).not.toContain(SECRET_CHAT);
  });

  it("answers an empty reply, without delivering, when it cannot send", async () => {
    const inactive = setup();
    const port = inactive.connect();
    for (const bad of [
      { type: "request", id: "a", prompt: "   " },
      { type: "request", id: "b", prompt: "x".repeat(8001) },
      { type: "request", id: "", prompt: "hi" },
      { type: "request", prompt: "hi" },
      { type: "other", id: "c", prompt: "hi" },
    ])
      port.postMessage(bad);
    await flush();
    expect(inactive.delivered).toHaveLength(0);
    expect(inactive.received.filter((m) => (m as { type: string }).type === "reply")).toEqual([
      { type: "reply", id: "a" },
      { type: "reply", id: "b" },
    ]);

    const offline = setup({}, false);
    const offlinePort = offline.connect();
    offlinePort.postMessage({ type: "request", id: "d", prompt: "hi" });
    await flush();
    expect(offline.delivered).toHaveLength(0);
    expect(offline.received.at(-1)).toEqual({ type: "reply", id: "d" });
  });

  it("stays silent after the environment changes or the tab closes", async () => {
    let environment: EnvironmentId | null = ENV;
    const { connect, received, sendReply, disconnect } = setup({ environment: () => environment });
    const port = connect();
    port.postMessage({ type: "request", id: "r3", prompt: "hello" });
    await flush();
    environment = "env-other" as EnvironmentId;
    sendReply.current!("late");
    await flush();
    expect(received.find((m) => (m as { text?: string }).text === "late")).toBeUndefined();
    disconnect();
  });
});
