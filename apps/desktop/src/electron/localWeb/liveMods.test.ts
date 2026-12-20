// @effect-diagnostics nodeBuiltinImport:off -- Run the bundled installers against an isolated guest document.
import * as NodeVM from "node:vm";
import { expect, it, vi } from "vite-plus/test";
import { createLiveMods, trackedAssets, modRevision } from "./liveMods.ts";
import {
  mods as draw,
  updateDrawMods,
} from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/drawdbMods.ts";

const origin = "http://127.0.0.1:32418";

function guest() {
  const document = window.document.implementation.createHTMLDocument();
  const diagram = { title: "Edited offline", saved: false };
  const page = Object.assign(new EventTarget(), { anDiagram: diagram });
  const context = { window: page, document, Event, location: { origin } };
  const execute = vi.fn(async (code: string) => NodeVM.runInNewContext(code, context));
  const contents = {
    getURL: () => context.location.origin,
    isDestroyed: () => false,
    on: vi.fn(),
    executeJavaScript: execute,
  } as unknown as Electron.WebContents;
  return { contents, context, diagram, execute };
}

it("refreshes drawDB in place without replacing an unsaved diagram, and ignores an old document's acknowledgement", async () => {
  const live = createLiveMods();
  const first = guest();
  const owner = new AbortController();
  const change = { enabled: async () => draw, script: updateDrawMods };
  await live.open(owner.signal, origin, [], change)(first.contents);
  expect(first.context.window.anDiagram).toBe(first.diagram);
  expect(first.context.window).toHaveProperty("anJoin", expect.any(Function));
  expect(live.state(draw[0]!, true)).toEqual({ active: true });
  const late = Promise.withResolvers<string[]>();
  first.execute.mockImplementationOnce(() => late.promise);
  const pending = live.refresh();
  await vi.waitFor(() => expect(first.execute).toHaveBeenCalledTimes(2));
  owner.abort();
  const next = guest();
  next.context.location.origin = "https://wrong.invalid";
  await live.open(new AbortController().signal, origin, [], change)(next.contents);
  late.resolve(["copy-join"]);
  await pending;
  expect(next.execute).not.toHaveBeenCalled();
  expect(live.state(draw[0]!, true)).toEqual({ active: false, reopenRequired: true });
});

it("only credits the executed revision of a startup mod and never reloads an unknown document", async () => {
  const live = createLiveMods();
  const host = guest();
  const mod = { id: "builtin", name: "Custom", description: "", script: "window.marker = 1" };
  const script = host.context.document.createElement("script");
  script.src = "/__local-web/builtin.js";
  host.context.document.head.append(script);
  const owner = new AbortController();
  await live.open(owner.signal, origin, [mod])(host.contents);
  expect(live.state(mod, true)).toEqual({ active: false, reopenRequired: true });
  await live.refresh();
  expect(host.execute).toHaveBeenCalledOnce();
  owner.abort();
  expect(live.state(mod, true)).toEqual({});
  const restarted = guest();
  const doc = restarted.context.document;
  doc.head.append(script);
  Object.defineProperty(doc, "currentScript", { value: script });
  NodeVM.runInNewContext(trackedAssets([mod])[0]!.script!, restarted.context);
  await live.open(new AbortController().signal, origin, [mod])(restarted.contents);
  expect(live.state(mod, true)).toEqual({ active: true });
  expect(live.state({ ...mod, script: "window.marker = 2" }, true)).toMatchObject({
    reopenRequired: true,
  });
  expect(live.state(mod, false)).toMatchObject({ reopenRequired: true });
  expect(restarted.context.window).toHaveProperty("marker", 1);
});

it("rejects a cached script with the right id but a different launch revision", async () => {
  const live = createLiveMods();
  const host = guest();
  const doc = host.context.document;
  const script = doc.createElement("script");
  script.src = "/__local-web/builtin.js";
  doc.head.append(script);
  Object.defineProperty(doc, "currentScript", { value: script });
  const old = { id: "builtin", name: "Custom", description: "", script: "window.marker = 1" };
  const latest = { ...old, script: "window.marker = 2" };
  NodeVM.runInNewContext(trackedAssets([old])[0]!.script!, host.context);
  await live.open(new AbortController().signal, origin, [latest])(host.contents);
  expect(live.state(latest, true)).toEqual({ active: false, reopenRequired: true });
});

it("releases the mod queue after a hung guest without crediting its late reply", async () => {
  vi.useFakeTimers();
  try {
    const live = createLiveMods();
    const host = guest();
    const late = Promise.withResolvers<string[]>();
    host.execute.mockImplementationOnce(() => late.promise);
    const open = live.open(new AbortController().signal, origin, [], {
      enabled: async () => draw,
      script: updateDrawMods,
    })(host.contents);
    await vi.advanceTimersByTimeAsync(3100);
    await open;
    late.resolve(["copy-join"]);
    expect(live.state(draw[0]!, true)).toEqual({ active: false, reopenRequired: true });
    await live.refresh();
    expect(live.state(draw[0]!, true)).toEqual({ active: true });
  } finally {
    vi.useRealTimers();
  }
});

it("verifies custom source against the guest's resource receipt without rewriting the file", async () => {
  const live = createLiveMods();
  const host = guest();
  const mod = {
    id: "custom",
    name: "Custom",
    description: "",
    script: "window.marker = 2",
    style: "body{color:red}",
  };
  expect(trackedAssets([mod])).toEqual([mod]);
  const doc = host.context.document;
  const script = doc.createElement("script");
  script.src = "/__local-web/custom.js";
  doc.head.append(script);
  const link = doc.createElement("link");
  link.href = "/__local-web/custom.css";
  Object.defineProperty(link, "sheet", { value: {} });
  doc.head.append(link);
  let stamp = modRevision({ ...mod, script: "window.marker = 1" });
  Object.assign(host.context, {
    performance: {
      getEntriesByName: (url: string) => [
        {
          initiatorType: url.endsWith(".css") ? "link" : "script",
          responseStatus: 200,
          serverTiming: [{ name: "mod", description: stamp }],
        },
      ],
    },
  });
  const owner = new AbortController();
  await live.open(owner.signal, origin, [mod])(host.contents);
  expect(live.state(mod, true)).toEqual({ active: false, reopenRequired: true });
  owner.abort();
  stamp = modRevision(mod);
  await live.open(new AbortController().signal, origin, [mod])(host.contents);
  expect(live.state(mod, true)).toEqual({ active: true });
});
