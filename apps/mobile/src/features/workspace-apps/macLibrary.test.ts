import {
  BearerConnectionTarget,
  type ConnectionCatalogEntry,
} from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";

import { withEnvironmentDisplayNames } from "../../state/remote-environment-projections";
import {
  fileApps,
  retainedMacs,
  retainedFileIds,
  libraryApps,
  recordMac,
  rememberStore,
  storeSeed,
  WEB_COPY,
  type MacLibrary,
} from "./macLibrary";

const m4 = EnvironmentId.make("m4");
const m5 = EnvironmentId.make("m5");
const t3 = { id: "t3", name: "T3 Code", version: "a", needsMac: true };
const draw = { id: "excalidraw", name: "Excalidraw", version: "a" };

function apps(library: MacLibrary, extra: Partial<Parameters<typeof libraryApps>[0]> = {}) {
  return libraryApps({
    library,
    environments: [
      { environmentId: m4, label: "M4" },
      { environmentId: m5, label: "M5" },
    ],
    additions: {},
    legacy: {},
    macApps: true,
    ...extra,
  });
}
const onHome = (list: ReturnType<typeof apps>) =>
  list.filter((app) => app.onHome).map((app) => app.id);
const find = (list: ReturnType<typeof apps>, id: string) => list.find((app) => app.id === id);

describe("phone app library", () => {
  it("numbers matching names in saved pairing order even when the later Mac appears first", () => {
    const pair = (environmentId: EnvironmentId, enabled: boolean): ConnectionCatalogEntry => ({
      target: new BearerConnectionTarget({
        environmentId,
        connectionId: environmentId,
        label: "Mac M4",
      }),
      enabled,
      profile: Option.none(),
    });
    const saved = recordMac(recordMac({}, m4, { name: "Mac M4", phoneApps: [draw] }), m5, {
      name: "Mac M4",
      phoneApps: [draw],
    });
    for (const enabled of [false, true]) {
      const entries = new Map([
        [m4, pair(m4, enabled)],
        [m5, { ...pair(m5, true), pinned: true }],
      ]);
      const catalog = withEnvironmentDisplayNames({ isReady: true, entries });
      const environments = Array.from(catalog.entries.values(), (entry) => entry.target).reverse();
      const app = find(apps({ ...saved, picked: { excalidraw: m5 } }, { environments }), draw.id);
      expect(app?.copies.map((copy) => copy.macName)).toEqual(["Mac M4 (2)", "Mac M4"]);
      expect(app?.source).toMatchObject({ environmentId: m5, macName: "Mac M4 (2)" });
      entries.delete(m4);
      expect(
        withEnvironmentDisplayNames({ isReady: true, entries }).entries.get(m5)?.target.label,
      ).toBe("Mac M4");
    }
  });

  it("keeps the last list when a Mac sends none, and takes an empty one as removal", () => {
    const saved = recordMac({}, m4, { name: "M4", phoneApps: [t3, draw] });
    expect(onHome(apps(saved))).toEqual(["t3", "excalidraw"]);
    expect(recordMac(saved, m4, { name: "M4" })).toBe(saved);
    expect(recordMac(saved, m4, { name: "M4", phoneApps: [t3, draw] })).toBe(saved);
    const emptied = recordMac(saved, m4, { name: "M4", phoneApps: [] });
    expect(onHome(apps(emptied))).toEqual([]);
  });

  it("keeps unreadable tiles in place across a Mac restart while applying saves and removals", () => {
    const removed = { ...draw, id: "old" };
    const added = { ...draw, id: "new" };
    const saved = recordMac({}, m4, { name: "M4", phoneApps: [t3, draw, removed] });
    const updated = { ...t3, version: "b" };
    const report = {
      name: "M4",
      phoneApps: [updated, added],
      unreadablePhoneAppIds: [draw.id, "unknown"],
    };
    const partial = recordMac(saved, m4, report);
    expect(partial.macs?.[m4]?.apps).toEqual([updated, draw, added]);
    expect(recordMac(partial, m4, report)).toBe(partial);
    expect(recordMac(partial, m5, report).macs?.[m5]?.apps).toEqual([updated, added]);
    expect(recordMac(partial, m4, { name: "M4", phoneApps: [added] }).macs?.[m4]?.apps).toEqual([
      added,
    ]);
  });

  it("forgets a Mac only when it is unpaired", () => {
    const saved = recordMac({}, m4, { name: "M4", phoneApps: [t3] });
    expect(onHome(apps(saved, { environments: [] }))).toEqual([]);
  });

  it("never turns a Mac app into its website on its own", () => {
    expect(find(apps({}), "t3")?.source.kind).toBe("needs-mac");
    expect(find(apps({}), "posthog")?.source.kind).toBe("needs-mac");
    expect(find(apps({}), "excalidraw")?.source.kind).toBe("web");
    const saved = recordMac({}, m4, { name: "M4", phoneApps: [t3] });
    expect(find(apps(saved), "t3")?.source).toMatchObject({ kind: "mac", environmentId: m4 });
    expect(find(apps({ ...saved, picked: { t3: WEB_COPY } }), "t3")?.source.kind).toBe("web");
  });

  it("asks once between two Macs and keeps the answer", () => {
    const both = recordMac(recordMac({}, m4, { name: "M4", phoneApps: [t3] }), m5, {
      name: "M5",
      phoneApps: [t3],
    });
    expect(find(apps(both), "t3")?.source.kind).toBe("choose");
    expect(find(apps({ ...both, picked: { t3: m5 } }), "t3")?.source).toMatchObject({
      macName: "M5",
    });
    // The answer given to the old picker carries over.
    const legacy = {
      t3: { environmentId: m5, sessionId: "old", name: "T3 Code", mac: "M5", website: false },
    };
    expect(find(apps(both, { legacy }), "t3")?.source).toMatchObject({ macName: "M5" });
  });

  it("leaves a removed app off Home and lists an uncustomized one without a tile", () => {
    const saved = recordMac({}, m4, {
      name: "M4",
      phoneApps: [draw],
      customizableApps: [{ id: "t3", name: "T3 Code" }],
    });
    expect(onHome(apps({ ...saved, hidden: ["excalidraw"] }))).toEqual([]);
    expect(find(apps(saved), "t3")).toMatchObject({
      onHome: false,
      customizable: { macName: "M4" },
    });
  });

  it("keeps the web store a drawing was made in across re-pairing", () => {
    const legacy = {
      excalidraw: {
        environmentId: m4,
        sessionId: "first-pairing",
        name: "Excalidraw",
        mac: "M4",
        website: false,
      },
    };
    const input = { library: {}, legacy, appId: "excalidraw", session: "second-pairing" };
    expect(storeSeed({ ...input, environmentId: m4 })).toBe("first-pairing");
    // Another Mac never shares a store.
    expect(storeSeed({ ...input, environmentId: m5 })).toBe("second-pairing");
    const stores = { [JSON.stringify([m4, "excalidraw"])]: "kept" };
    expect(storeSeed({ ...input, library: { stores }, environmentId: m4 })).toBe("kept");
    expect(rememberStore({ stores }, m4, draw.id, "replacement").stores).toEqual(stores);
    expect(rememberStore({}, m4, draw.id, "")).toEqual({});
  });

  it("keeps the first committed store when two opens start with different pairings", () => {
    const first = (library: MacLibrary) => rememberStore(library, m4, draw.id, "first");
    const second = (library: MacLibrary) => rememberStore(library, m4, draw.id, "second");
    expect(second(first({}))).toEqual(first({}));
    expect(first(second({}))).toEqual(second({}));
  });
});

it("retains app files through route loss and forgets revoked or removed Macs", () => {
  const entries = new Map([
    [m4, {}],
    [m5, {}],
  ]);
  expect(retainedMacs({ isReady: false, entries }, () => undefined)).toBeNull();
  expect(retainedMacs({ isReady: true, entries }, () => "timeout")).toEqual([m4, m5]);
  expect(
    retainedMacs({ isReady: true, entries }, (id) => (id === m4 ? "session_revoked" : undefined)),
  ).toEqual([m5]);
  entries.delete(m4);
  expect(retainedMacs({ isReady: true, entries }, () => undefined)).toEqual([m5]);
});

it("rechecks the same file apps on reconnect and ignores live-only and older hosts", () => {
  const saved = { ...draw, needsMac: false };
  const report = [draw, t3, saved];
  expect(fileApps(true, report)).toEqual([saved]);
  expect(fileApps(false, report)).toBeUndefined();
  expect(fileApps(true, report)).toEqual([saved]);
});

it("prunes only a complete report and preserves unreadable apps without tiles", () => {
  expect(retainedFileIds(undefined, ["unknown"])).toBeUndefined();
  expect(retainedFileIds([], ["unknown"])).toEqual(["unknown"]);
  expect(retainedFileIds([{ ...draw, needsMac: false }, t3], [t3.id])).toEqual([draw.id]);
  expect(retainedFileIds([])).toEqual([]);
});
