/// <reference lib="esnext.disposable" />
import { describe, expect, it, vi } from "vite-plus/test";
import { claimWorkspaceAppTab } from "./workspaceAppTabClaim";

const baseUrl = "https://apps.example/mail";

function guestGlobals(
  fetch: typeof globalThis.fetch,
  storage: Record<string, string>,
  href = `${baseUrl}/inbox`,
) {
  const previous = new Map<string, PropertyDescriptor | undefined>();
  const sessionStorage = { getItem: (key: string) => storage[key] ?? null };
  for (const [key, value] of Object.entries({ fetch, location: { href }, sessionStorage })) {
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
const serialized = () =>
  new Function(`return (${claimWorkspaceAppTab.toString()})`)() as typeof claimWorkspaceAppTab;

describe("guest tab claim", () => {
  it("records this pane's own tab as the app's last used with its own session", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response("{}"));
    using _guest = guestGlobals(fetch, { "agent-native:browser-tab-id:/mail": "pane-tab_1" });
    expect(await serialized()(baseUrl)).toEqual({ tabId: "pane-tab_1" });
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe(`${baseUrl}/_agent-native/application-state/browser-tab-used`);
    expect(init).toMatchObject({ method: "PUT", credentials: "include", mode: "same-origin" });
    const headers = new Headers(init?.headers);
    expect(headers.get("x-agent-native-browser-tab")).toBe("pane-tab_1");
    expect(headers.get("x-request-source")).toBe("pane-tab_1");
    expect(headers.get("authorization")).toBeNull();
  });

  it("falls back to the unscoped storage key", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response("{}"));
    using _guest = guestGlobals(fetch, { "agent-native:browser-tab-id": "plain-tab" });
    expect(await serialized()(baseUrl)).toEqual({ tabId: "plain-tab" });
  });

  it.each([
    ["no stored tab id", {}, `${baseUrl}/inbox`, "claim_refused"],
    [
      "an unsafe tab id",
      { "agent-native:browser-tab-id": "a b/c" },
      `${baseUrl}/inbox`,
      "claim_refused",
    ],
    [
      "another origin",
      { "agent-native:browser-tab-id": "t" },
      "https://evil.example/mail/x",
      "sign_in_required",
    ],
    [
      "the sign-in page",
      { "agent-native:browser-tab-id": "t" },
      `${baseUrl}/sign-in`,
      "sign_in_required",
    ],
  ])("makes no request for %s", async (_name, storage, href, code) => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response("{}"));
    using _guest = guestGlobals(fetch, storage, href);
    expect(await serialized()(baseUrl)).toEqual({ code });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    [401, "sign_in_required"],
    [500, "claim_refused"],
  ])("reports a %s answer", async (status, code) => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response("no", { status }));
    using _guest = guestGlobals(fetch, { "agent-native:browser-tab-id": "t" });
    expect(await serialized()(baseUrl)).toEqual({ code });
  });
});
