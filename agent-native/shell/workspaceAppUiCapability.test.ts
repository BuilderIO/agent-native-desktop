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
  it("applies only to the foreground-gated Mail and Calendar mounts", () => {
    expect(needsForegroundUiCapability("https://apps.example/calendar-2")).toBe(true);
    expect(needsForegroundUiCapability("https://apps.example/mail-2/")).toBe(true);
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
