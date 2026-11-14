import { describe, expect, it, vi } from "vite-plus/test";
import {
  mintWorkspaceAppUiCapability,
  needsForegroundUiCapability,
} from "./workspaceAppUiCapability";

const baseUrl = "https://apps.example/calendar-2";

function withGuest(
  fetch: typeof globalThis.fetch,
  href: string,
  visibilityState: DocumentVisibilityState = "visible",
) {
  const previous = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    fetch,
    location: { href },
    document: { visibilityState },
  })) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  return {
    [Symbol.dispose]() {
      for (const [key, value] of previous) {
        if (value) Object.defineProperty(globalThis, key, value);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
}

describe("pane UI capability", () => {
  it("applies only to the foreground-gated Calendar mount", () => {
    expect(needsForegroundUiCapability("https://apps.example/calendar-2/")).toBe(true);
    expect(needsForegroundUiCapability("https://apps.example/mail-2")).toBe(false);
    expect(needsForegroundUiCapability("https://apps.example/tasks-2")).toBe(false);
    expect(needsForegroundUiCapability("not a url")).toBe(false);
  });

  it("mints with one cookie-only same-origin GET under the app's own base", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ ok: true }));
    using _guest = withGuest(fetch, `${baseUrl}/week/2026/11/13`);
    const serialized = new Function(
      `return (${mintWorkspaceAppUiCapability.toString()})`,
    )() as typeof mintWorkspaceAppUiCapability;
    expect(await serialized(baseUrl, "_agent-native/ui-capability")).toBe(true);
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(`${baseUrl}/_agent-native/ui-capability`);
    expect(init).toMatchObject({ credentials: "include", mode: "same-origin", redirect: "error" });
    expect(init?.method).toBeUndefined();
    expect(init?.headers).toBeUndefined();
  });

  it("never fetches from another origin or app mount, and reports refusals", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({}, { status: 403 }));
    for (const href of ["https://other.example/calendar-2", "https://apps.example/mail-2"]) {
      using _guest = withGuest(fetch, href);
      expect(await mintWorkspaceAppUiCapability(baseUrl, "_agent-native/ui-capability")).toBe(
        false,
      );
    }
    expect(fetch).not.toHaveBeenCalled();
    using _guest = withGuest(fetch, baseUrl);
    expect(await mintWorkspaceAppUiCapability(baseUrl, "_agent-native/ui-capability")).toBe(false);
  });

  it("never fetches while the pane is hidden", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ ok: true }));
    using _guest = withGuest(fetch, baseUrl, "hidden");
    expect(await mintWorkspaceAppUiCapability(baseUrl, "_agent-native/ui-capability")).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });
});

vi.mock("react", () => ({ useEffect: vi.fn(), useRef: vi.fn() }));

async function mountCapability(shown = true, url = baseUrl) {
  const { useEffect, useRef } = await import("react");
  const { useWorkspaceAppUiCapability, workspaceAppCapabilitySettled } =
    await import("./workspaceAppUiCapability");
  const shownRef = { current: shown };
  vi.mocked(useRef).mockReturnValue(shownRef);
  vi.mocked(useEffect).mockClear();
  const guest = Object.assign(new EventTarget(), {
    executeJavaScript: vi.fn(() => Promise.resolve(true)),
    reload: vi.fn(),
  }) as unknown as HTMLElement & {
    executeJavaScript: ReturnType<typeof vi.fn<() => Promise<boolean>>>;
    reload: ReturnType<typeof vi.fn>;
  };
  useWorkspaceAppUiCapability(url, { current: guest }, "persist:test", shown);
  const effects = vi.mocked(useEffect).mock.calls.map(([effect]) => effect);
  effects[0]!();
  const cleanup = effects[1]!();
  return {
    guest,
    setShown(shown: boolean) {
      vi.mocked(useEffect).mockClear();
      useWorkspaceAppUiCapability(url, { current: guest }, "persist:test", shown);
      vi.mocked(useEffect).mock.calls[0]![0]();
    },
    settled: (timeoutMs?: number) => workspaceAppCapabilitySettled(guest, timeoutMs),
    [Symbol.dispose]() {
      cleanup?.();
    },
  };
}

it("waits through the first mint and the reload's next DOM readiness", async () => {
  using pane = await mountCapability();
  let minted!: (value: boolean) => void;
  pane.guest.executeJavaScript.mockImplementationOnce(
    () =>
      new Promise<boolean>((resolve) => {
        minted = resolve;
      }),
  );
  pane.guest.dispatchEvent(new Event("dom-ready"));
  const done = vi.fn();
  const pending = pane.settled().then(done);
  await Promise.resolve();
  expect(done).not.toHaveBeenCalled();
  pane.guest.dispatchEvent(new Event("did-finish-load"));
  minted(true);
  await Promise.resolve();
  expect(pane.guest.reload).toHaveBeenCalledTimes(1);
  expect(done).not.toHaveBeenCalled();
  pane.guest.dispatchEvent(new Event("dom-ready"));
  await pending;
  expect(done).toHaveBeenCalledOnce();
  expect(pane.guest.reload).toHaveBeenCalledTimes(1);
});

it.each([baseUrl, "https://apps.example/mail-2"])(
  "settles immediately with no pending capability for %s",
  async (url) => {
    using pane = await mountCapability(true, url);
    await expect(pane.settled()).resolves.toBeUndefined();
  },
);

it.each(["mint", "reload"])("caps capability settling during a stuck %s", async (stage) => {
  vi.useFakeTimers();
  try {
    using pane = await mountCapability();
    if (stage === "mint")
      pane.guest.executeJavaScript.mockImplementationOnce(() => new Promise(() => {}));
    pane.guest.dispatchEvent(new Event("dom-ready"));
    const done = vi.fn();
    const pending = pane.settled().then(done);
    await vi.advanceTimersByTimeAsync(9999);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await pending;
    expect(done).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it("never executes guest code while hidden and mints once when shown", async () => {
  vi.useFakeTimers();
  try {
    using pane = await mountCapability(false);
    pane.guest.dispatchEvent(new Event("dom-ready"));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(pane.guest.executeJavaScript).not.toHaveBeenCalled();
    pane.setShown(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(pane.guest.executeJavaScript).toHaveBeenCalledTimes(1);
    expect(pane.guest.reload).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("bounds the caller's wait without clearing the guest's pending reload", async () => {
  vi.useFakeTimers();
  try {
    using pane = await mountCapability();
    pane.guest.dispatchEvent(new Event("dom-ready"));
    const pending = pane.settled();
    const bounded = pane.settled(400);
    await vi.advanceTimersByTimeAsync(400);
    await bounded;
    const done = vi.fn();
    void pending.then(done);
    await Promise.resolve();
    expect(done).not.toHaveBeenCalled();
    pane.guest.dispatchEvent(new Event("dom-ready"));
    await pending;
    expect(done).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
