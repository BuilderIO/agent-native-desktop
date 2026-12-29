import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  communityInstallItem,
  fetchStoreInstallCount,
  isValidStoreInstallItem,
  officialAppInstallItem,
  officialModInstallItem,
  parseStoreInstallCount,
  resetStoreInstallCountCacheForTest,
} from "./StoreInstallCount";

const VALID_UUID = "123e4567-e89b-42d3-a456-426614174000";

describe("Desktop StoreInstallCount helpers", () => {
  afterEach(() => {
    resetStoreInstallCountCacheForTest();
    vi.restoreAllMocks();
  });

  it("maps only public official app/mod catalog IDs and valid community UUIDs", () => {
    expect(officialAppInstallItem("excalidraw")).toBe("official/excalidraw");
    expect(officialAppInstallItem("mail-2")).toBe("official/mail");
    expect(officialAppInstallItem("local:private")).toBeUndefined();
    expect(officialAppInstallItem("unknown-app")).toBeUndefined();

    expect(officialModInstallItem("simple-sidebar")).toBe("official/simple-sidebar");
    expect(officialModInstallItem("figcraft-classic")).toBe("official/figcraft-classic-tools");
    expect(officialModInstallItem("dbeaver:assistant")).toBe("official/dbeaver-assistant");
    expect(officialModInstallItem("unlisted-mod")).toBeUndefined();

    expect(communityInstallItem(VALID_UUID.toUpperCase())).toBe(`community/${VALID_UUID}`);
    expect(communityInstallItem("not-a-uuid")).toBeUndefined();
    expect(isValidStoreInstallItem("official/excalidraw")).toBe(true);
    expect(isValidStoreInstallItem(`community/${VALID_UUID}`)).toBe(true);
    expect(isValidStoreInstallItem("official/../secret")).toBe(false);
    expect(isValidStoreInstallItem("community/not-a-uuid")).toBe(false);
  });

  it("parses only positive integer install counts and treats hidden {} as null", () => {
    expect(parseStoreInstallCount({})).toBeNull();
    expect(parseStoreInstallCount({ installs: 0 })).toBeNull();
    expect(parseStoreInstallCount({ installs: -3 })).toBeNull();
    expect(parseStoreInstallCount({ installs: 1.5 })).toBeNull();
    expect(parseStoreInstallCount({ installs: "42" })).toBeNull();
    expect(parseStoreInstallCount(null)).toBeNull();
    expect(parseStoreInstallCount({ installs: 42 })).toBe(42);
  });

  it("fetches GET store-installs, caches results, and skips invalid items", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ installs: 123 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );

    expect(
      await fetchStoreInstallCount("app", "official/bad slug!", { fetchImpl: fetchMock }),
    ).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    const first = await fetchStoreInstallCount("app", "official/excalidraw", {
      fetchImpl: fetchMock,
    });
    const second = await fetchStoreInstallCount("app", "official/excalidraw", {
      fetchImpl: fetchMock,
    });

    expect(first).toBe(123);
    expect(second).toBe(123);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://labs.agent-native.com/dispatch/_agent-native/store-installs?kind=app&item=official%2Fexcalidraw",
      expect.objectContaining({ method: "GET", credentials: "omit" }),
    );
  });

  it("returns null on {} hidden response, HTTP errors, and network failures", async () => {
    const emptyFetch = vi.fn(async () => new Response("{}", { status: 200 }));
    expect(
      await fetchStoreInstallCount("mod", `community/${VALID_UUID}`, { fetchImpl: emptyFetch }),
    ).toBeNull();

    resetStoreInstallCountCacheForTest();
    const errorFetch = vi.fn(async () => new Response("error", { status: 503 }));
    expect(
      await fetchStoreInstallCount("mod", `community/${VALID_UUID}`, { fetchImpl: errorFetch }),
    ).toBeNull();

    resetStoreInstallCountCacheForTest();
    const failFetch = vi.fn(async () => {
      throw new Error("offline");
    });
    expect(
      await fetchStoreInstallCount("mod", `community/${VALID_UUID}`, { fetchImpl: failFetch }),
    ).toBeNull();
  });
});
