import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  attachSkylineBridge,
  isSkylineUrl,
  SKYLINE_ID,
  type SkylineDeps,
  type SkylineRoster,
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
  const asked: { editorProvider: ProviderInstanceId; prompt: string; signal: AbortSignal }[] = [];
  const answers: { resolve: (text: string | null) => void; reject: (error: Error) => void }[] = [];
  let notify = () => {};
  const roster: SkylineRoster = {
    editorRecipients: recipients
      ? [
          { name: "Codex", editorProvider: "codex" as ProviderInstanceId },
          { name: "Claude", editorProvider: PROVIDER },
        ]
      : [],
  };
  const deps: SkylineDeps = {
    environment: () => ENV,
    roster: () => roster,
    subscribe: (listener) => {
      notify = listener;
      return () => {};
    },
    reply: (editorProvider, prompt, signal) =>
      new Promise((resolve, reject) => {
        asked.push({ editorProvider, prompt, signal });
        answers.push({ resolve, reject });
      }),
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
  return { posted, asked, answers, received, connect, notify: () => notify(), disconnect };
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

  it("sends a fresh request as one stateless private reply request, with nothing but the prompt", async () => {
    const { asked, answers, connect, received } = setup();
    const port = connect();
    port.postMessage({ type: "request", id: "r1", prompt: "  Draft a polite no  " });
    await flush();
    expect(asked).toHaveLength(1);
    expect(Object.keys(asked[0]!).sort()).toEqual(["editorProvider", "prompt", "signal"]);
    expect(asked[0]).toMatchObject({ editorProvider: PROVIDER, prompt: "Draft a polite no" });
    answers[0]!.resolve("Thanks, but I can't make it.");
    await flush();
    expect(received.at(-1)).toEqual({
      type: "reply",
      id: "r1",
      text: "Thanks, but I can't make it.",
    });
  });

  it("never opens an Agent-Native chat or reaches the shared mention path", async () => {
    const mention = vi.fn();
    const roster = {
      editorRecipients: [{ name: "Claude", editorProvider: PROVIDER }],
      deliver: mention,
    } as SkylineRoster;
    const { asked, connect } = setup({ roster: () => roster });
    connect().postMessage({ type: "request", id: "r1", prompt: "hello" }, []);
    await flush();
    expect(asked).toHaveLength(1);
    expect(mention).not.toHaveBeenCalled();
  });

  it("ignores guest-supplied recipients, labels, sources and selections", async () => {
    const { asked, connect } = setup();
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
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ editorProvider: PROVIDER, prompt: "hello" });
    expect(JSON.stringify(asked[0]!.prompt)).not.toContain(SECRET_CHAT);
  });

  it("answers an empty reply, without asking, when it cannot send", async () => {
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
    expect(inactive.asked).toHaveLength(0);
    expect(inactive.received.filter((m) => (m as { type: string }).type === "reply")).toEqual([
      { type: "reply", id: "a" },
      { type: "reply", id: "b" },
    ]);

    const offline = setup({}, false);
    const offlinePort = offline.connect();
    offlinePort.postMessage({ type: "request", id: "d", prompt: "hi" }, []);
    await flush();
    expect(offline.asked).toHaveLength(0);
    expect(offline.received.at(-1)).toEqual({ type: "reply", id: "d" });
  });

  it("answers an empty reply when the server refuses or fails, and allows one request at a time", async () => {
    const { asked, answers, connect, received } = setup();
    const port = connect();
    port.postMessage({ type: "request", id: "r1", prompt: "first" });
    port.postMessage({ type: "request", id: "r2", prompt: "second" });
    await flush();
    expect(asked).toHaveLength(1);
    expect(received.at(-1)).toEqual({ type: "reply", id: "r2" });
    answers[0]!.reject(new Error("refused: " + SECRET_CHAT));
    await flush();
    expect(received.at(-1)).toEqual({ type: "reply", id: "r1" });
    expect(JSON.stringify(received)).not.toContain(SECRET_CHAT);
    port.postMessage({ type: "request", id: "r3", prompt: "third" });
    await flush();
    answers[1]!.resolve(null);
    await flush();
    expect(received.at(-1)).toEqual({ type: "reply", id: "r3" });
  });

  it("cancels the request and stays silent after the environment changes or the tab closes", async () => {
    let environment: EnvironmentId | null = ENV;
    const { asked, answers, connect, received, disconnect } = setup({
      environment: () => environment,
    });
    const port = connect();
    port.postMessage({ type: "request", id: "r3", prompt: "hello" });
    await flush();
    environment = "env-other" as EnvironmentId;
    answers[0]!.resolve("late");
    await flush();
    expect(received.find((m) => (m as { text?: string }).text === "late")).toBeUndefined();

    environment = ENV;
    port.postMessage({ type: "request", id: "r4", prompt: "again" });
    await flush();
    expect(asked[1]!.signal.aborted).toBe(false);
    disconnect();
    expect(asked[1]!.signal.aborted).toBe(true);
    answers[1]!.resolve("after close");
    await flush();
    expect(received.find((m) => (m as { text?: string }).text === "after close")).toBeUndefined();
  });
});
