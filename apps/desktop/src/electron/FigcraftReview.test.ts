// @effect-diagnostics nodeBuiltinImport:off -- Exercise the serialized guest in isolation.
import * as NodeVM from "node:vm";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { expect, it, vi } from "vite-plus/test";
import { installReview } from "./FigcraftReview.ts";
import { photoImportScript } from "./PhotoImport.ts";

const origin = "t3code-dev://app";
const variants = [{ width: 390, fill: "#1256AB" }];
async function editor() {
  const doc = { id: 22, currentPage: 1, selection: [4] };
  const layer = { id: 4, type: "FRAME", name: "Cover", width: 480, height: 720, locked: false };
  const copy = { ...layer, id: 9 };
  const commands: string[] = [];
  const request = vi.fn(
    async (method: string, args: { command: string; id: number; document: number }) => {
      if (method === "document.inspect") return doc;
      expect(args.document).toBe(22);
      if (method === "node.get") return args.id === 4 ? layer : copy;
      if (method === "ui.render") return { data: "png" };
      commands.push(args.command);
      if (args.command === "comment.list") return { comments: [] };
      if (args.command === "command.batch") return [{ ids: [9] }, { ok: true }];
      return {};
    },
  );
  const parent = {};
  let receive!: (event: object) => void;
  const port = {
    postMessage: vi.fn(),
    onmessage: undefined as undefined | ((event: object) => Promise<void>),
  };
  NodeVM.runInNewContext("(" + installReview.toString() + ")(" + JSON.stringify(origin) + ")", {
    window: {
      parent,
      figcraft: { request },
      addEventListener: (_: string, fn: typeof receive) => {
        receive = fn;
      },
    },
  });
  const event = { source: parent, origin, ports: [port], data: { channel: "figcraft:review" } };
  receive({ ...event, origin: "https://other.invalid" });
  receive({ ...event, source: {} });
  expect(request).not.toHaveBeenCalled();
  receive(event);
  await vi.waitFor(() =>
    expect(port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ id: 4, ok: true }), []),
  );
  async function send(action: string, id: number, items = variants) {
    await port.onmessage!({ data: { action, id, items } });
    return port.postMessage.mock.lastCall?.[0];
  }
  return { doc, copy, commands, send };
}
it("pins a proposal to the captured file and refuses stale or malformed edits", async () => {
  const { doc, commands, send } = await editor();
  doc.id = 23;
  expect(await send("create", 4)).toEqual({ ok: false });
  doc.id = 22;
  expect(await send("create", 4, [{ width: 20, fill: "red" }])).toEqual({ ok: false });
  expect(await send("discard", 4)).toEqual({ ok: false });
  expect(commands).toEqual(["comment.list"]);
});
it("only deletes unmodified copies created by this port", async () => {
  const { copy, commands, send } = await editor();
  expect(await send("create", 4)).toEqual({ ok: true, ids: [9] });
  expect(await send("export", 9)).toEqual({ ok: true, png: "png" });
  copy.name = "User edit";
  expect(await send("discard", 9)).toEqual({ ok: false });
  expect(commands).not.toContain("edit.delete");
  copy.name = "Cover";
  expect(await send("discard", 9)).toEqual({ ok: true });
  expect(await send("discard", 9)).toEqual({ ok: false });
  expect(commands.filter((c) => c === "edit.delete")).toHaveLength(1);
});
it("only opens the file drop channel on a dedicated pinned PhotoCraft copy", () => {
  const pin = artcraftCatalog.find((app) => app.id === "photocraft")!.web!;
  const base = "t3code-dev://photocraft.artcraft.invalid/";
  const url = new URL(base + "?photoCopy");
  expect(photoImportScript(url, pin, origin)).toContain("photocraft:import");
  expect(photoImportScript(new URL(base), pin, origin)).toBe("");
  expect(photoImportScript(url, { ...pin, version: "other" }, origin)).toBe("");
  expect(photoImportScript(url, { ...pin, sha256: "other" }, origin)).toBe("");
});
