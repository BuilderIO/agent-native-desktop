import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { STAR_PROMPT_FRICTION_COOLDOWN_MS } from "../lib/starPromptFriction";
import type { toastManager } from "./ui/toast";

const { add, update, openExternal, commands, starred, page, threads } = vi.hoisted(() => ({
  add: vi.fn<typeof toastManager.add>(),
  update: vi.fn<typeof toastManager.update>(),
  openExternal: vi.fn(async (_url: string) => {}),
  commands: { checkStarred: {}, star: {} },
  starred: { value: false, failed: false, starWorks: true, duringCheck: () => {} },
  page: {
    focused: true,
    alerts: [] as Array<{ textContent: string; visible?: boolean; role?: string }>,
  },
  threads: {
    running: false,
    pending: false,
  },
}));
vi.mock("./ui/toast", () => ({ toastManager: { add, update, close: vi.fn() } }));
vi.mock("../localApi", () => ({ readLocalApi: () => ({ shell: { openExternal } }) }));
vi.mock("../rpc/atomRegistry", () => ({ appAtomRegistry: {} }));
vi.mock("../state/sourceControl", () => ({ sourceControlEnvironment: commands }));
vi.mock("../state/entities", () => ({
  readThreadShells: () => [
    {
      runtime: { status: threads.running ? "running" : "idle" },
      hasPendingApprovals: threads.pending,
    },
  ],
}));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  runAtomCommand: async (_registry: unknown, command: unknown) => {
    if (command === commands.star) return { _tag: "Success", value: starred.starWorks };
    starred.duringCheck();
    return starred.failed ? { _tag: "Failure" } : { _tag: "Success", value: starred.value };
  },
}));

const environmentId = EnvironmentId.make("environment-1");

function setup({ writable = true, alreadyStarred = false } = {}) {
  add.mockReset();
  update.mockReset();
  openExternal.mockClear();
  starred.value = alreadyStarred;
  starred.failed = false;
  starred.starWorks = true;
  starred.duringCheck = () => {};
  page.focused = true;
  page.alerts = [];
  threads.running = false;
  threads.pending = false;
  const store = new Map<string, string>();
  vi.stubGlobal("document", {
    hasFocus: () => page.focused,
    querySelectorAll: (selector: string) =>
      page.alerts
        .filter((alert) => selector.includes(`[role="${alert.role ?? "alert"}"]`))
        .map((alert) => ({
          textContent: alert.textContent,
          getAttribute: () => alert.role ?? "alert",
          getClientRects: () => (alert.visible === false ? [] : [{}]),
        })),
  });
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (!writable) throw new Error("QuotaExceededError");
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    },
  });
  return store;
}

async function startSession() {
  vi.resetModules();
  return import("./GitHubStarPrompt");
}

const click = (props: unknown) => (props as { onClick: () => unknown }).onClick();

describe("GitHubStarPrompt intentional gating", () => {
  vi.useFakeTimers();

  it("fires only on genuine positive moments, once per session, and never again once closed", async () => {
    vi.setSystemTime(new Date("2026-12-17T12:00:00Z"));
    setup();
    let session = await startSession();
    // Blind idle time without a positive moment must never trigger the prompt.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(add).not.toHaveBeenCalled();

    await session.recordPositiveMoment(environmentId);
    await session.recordPositiveMoment(environmentId);
    expect(add).toHaveBeenCalledOnce();

    session = await startSession();
    await session.recordPositiveMoment(environmentId);
    expect(add).toHaveBeenCalledTimes(2);

    add.mock.lastCall?.[0].onClose?.();
    session = await startSession();
    await session.recordPositiveMoment(environmentId);
    expect(add).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });

  it("suppresses the prompt for at least 15 minutes after any friction or failed preview", async () => {
    vi.setSystemTime(new Date("2026-12-17T12:00:00Z"));
    setup();
    const session = await startSession();

    session.recordStarPromptFriction();
    await session.recordPositiveMoment(environmentId);
    expect(add).not.toHaveBeenCalled();

    // Still suppressed 14 minutes 59 seconds later, even across a reload.
    await vi.advanceTimersByTimeAsync(STAR_PROMPT_FRICTION_COOLDOWN_MS - 1_000);
    const reloaded = await startSession();
    await reloaded.recordPositiveMoment(environmentId);
    expect(add).not.toHaveBeenCalled();

    // Allowed once cooldown elapses.
    await vi.advanceTimersByTimeAsync(1_000);
    await reloaded.recordPositiveMoment(environmentId);
    expect(add).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it("never shows while an error alert is visible, a turn is running, or the window is unfocused", async () => {
    vi.setSystemTime(new Date("2026-12-17T12:00:00Z"));
    setup();
    const session = await startSession();

    page.alerts = [{ textContent: "public/.htaccess: hidden files are not served." }];
    await session.recordPositiveMoment(environmentId);
    expect(add).not.toHaveBeenCalled();

    page.alerts = [{ textContent: "", role: "dialog" }];
    await session.recordPositiveMoment(environmentId);
    expect(add).not.toHaveBeenCalled();

    page.alerts = [];
    threads.running = true;
    await session.recordPositiveMoment(environmentId);
    expect(add).not.toHaveBeenCalled();

    threads.running = false;
    starred.duringCheck = () => {
      threads.pending = true;
    };
    await session.recordPositiveMoment(environmentId);
    expect(add).not.toHaveBeenCalled();

    threads.pending = false;
    starred.duringCheck = () => {};
    page.focused = false;
    await session.recordPositiveMoment(environmentId);
    expect(add).not.toHaveBeenCalled();

    // Friction arriving while alreadyStarred is in flight also blocks display.
    page.focused = true;
    starred.duringCheck = () => session.recordStarPromptFriction();
    await session.recordPositiveMoment(environmentId);
    expect(add).not.toHaveBeenCalled();

    // Once clear and past cooldown, a genuine positive moment succeeds.
    starred.duringCheck = () => {};
    await vi.advanceTimersByTimeAsync(STAR_PROMPT_FRICTION_COOLDOWN_MS);
    await session.recordPositiveMoment(environmentId);
    expect(add).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it("never asks when a dismissal could not be saved", async () => {
    setup({ writable: false });
    const session = await startSession();
    await session.recordPositiveMoment(environmentId);
    expect(add).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("never asks once the environment's GitHub account starred the repo", async () => {
    setup({ alreadyStarred: true });
    let session = await startSession();
    await session.recordPositiveMoment(environmentId);
    starred.value = false;
    session = await startSession();
    await session.recordPositiveMoment(environmentId);
    expect(add).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("skips an unavailable server check without permanently dismissing", async () => {
    const store = setup();
    starred.failed = true;
    const session = await startSession();
    await session.recordPositiveMoment(environmentId);
    expect(add).not.toHaveBeenCalled();
    expect(store.has("t3code:github-star-prompt:dismissed")).toBe(false);
    starred.failed = false;
    await session.recordPositiveMoment(environmentId);
    expect(add).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it("never asks when another tab dismisses it during the star check", async () => {
    const store = setup();
    starred.duringCheck = () => store.set("t3code:github-star-prompt:dismissed", "true");
    const session = await startSession();
    await session.recordPositiveMoment(environmentId);
    expect(add).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("stars BuilderIO/agent-native on click, opens GitHub when starring fails, and handles expired activation", async () => {
    const store = setup();
    await (await startSession()).recordPositiveMoment(environmentId);
    click(add.mock.lastCall?.[0].actionProps);
    await vi.advanceTimersByTimeAsync(0);
    expect(update.mock.lastCall?.[1]).toMatchObject({ title: "Thanks for the star!" });
    expect(store.get("t3code:github-star-prompt:dismissed")).toBe("true");
    expect(openExternal).not.toHaveBeenCalled();

    setup();
    starred.starWorks = false;
    await (await startSession()).recordPositiveMoment(environmentId);
    click(add.mock.lastCall?.[0].actionProps);
    await vi.advanceTimersByTimeAsync(0);
    expect(openExternal).toHaveBeenCalledWith("https://github.com/BuilderIO/agent-native");
    expect(update.mock.lastCall?.[1]).not.toMatchObject({
      actionProps: { children: "Open GitHub" },
    });

    setup();
    starred.starWorks = false;
    vi.stubGlobal("navigator", { userActivation: { isActive: false } });
    await (await startSession()).recordPositiveMoment(environmentId);
    click(add.mock.lastCall?.[0].actionProps);
    await vi.advanceTimersByTimeAsync(0);
    const fallback = update.mock.lastCall?.[1];
    expect(fallback).toMatchObject({ actionProps: { children: "Open GitHub" } });
    expect(openExternal).not.toHaveBeenCalled();
    click(typeof fallback === "object" ? fallback.actionProps : undefined);
    expect(openExternal).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });
});
