// @effect-diagnostics nodeBuiltinImport:off -- Run the JS added by each pinned source patch.
import * as NodeFS from "node:fs";
import * as NodeVM from "node:vm";
import { expect, it, vi } from "vite-plus/test";

function editor(id: string) {
  const patch = NodeFS.readFileSync(
    new URL(`../../../../agent-native/mods/${id}/001-native.patch`, import.meta.url),
    "utf8",
  );
  const script = patch
    .split(`+++ b/apps/${id}-web/agent-native.js\n`)[1]!
    .split("\ndiff --git")[0]!
    .split("\n")
    .filter((line) => line.startsWith("+"))
    .map((line) => line.slice(1))
    .join("\n");
  const win = new EventTarget();
  const parent = {};
  const request = vi.fn<(command: string, input: unknown) => Promise<unknown>>();
  Object.assign(win, { figcraft: { request } });
  let now = 0;
  const clicked: string[] = [];
  const revokeObjectURL = vi.fn();
  NodeVM.runInNewContext(script, {
    window: win,
    location: { search: "", protocol: "t3code:" },
    parent,
    crypto,
    Blob,
    Event,
    setTimeout,
    clearTimeout,
    performance: { now: () => now },
    URL: { createObjectURL: () => "blob:" + clicked.length, revokeObjectURL },
    document: {
      body: { append() {} },
      createElement: () => ({
        href: "",
        click() {
          clicked.push(this.href);
        },
        remove() {},
      }),
    },
  });
  const api = (
    win as EventTarget & {
      agentNative: {
        comment: (name: string, doc: string, thread: string, text: string) => void;
        response: (doc: string, thread: string) => string;
        saveDocument: (name: string, data: Uint8Array) => boolean;
        saveResult: () => string;
        selected: (raw: string) => void;
        selection: (item: unknown) => void;
        takeEdit: () => string | undefined;
        finishEdit: (ok: boolean) => void;
      };
    }
  ).agentNative;
  return {
    connect() {
      const postMessage = vi.fn();
      const port = { postMessage, close: vi.fn(), onmessage: (_event: { data: unknown }) => {} };
      win.dispatchEvent(
        Object.assign(new Event("message"), {
          source: parent,
          origin: "t3code://app",
          ports: [port],
          data: { channel: "agent-native:editor" },
        }),
      );
      const select = (documentId: string) => {
        const metadata: { count: number; editTarget?: string } = { count: 1 };
        api.selection({ documentId, id: "2", metadata });
        return metadata.editTarget;
      };
      const send = (target: string | undefined, fields: object) =>
        port.onmessage({
          data: {
            type: "editSelection",
            id: "edit",
            target,
            expires: Number.MAX_SAFE_INTEGER,
            ...fields,
          },
        });
      return {
        select,
        send,
        postMessage,
        request,
        api,
        receive: (data: unknown) => port.onmessage({ data }),
      };
    },
    begin: () => api.saveDocument("same-name", new Uint8Array([42])),
    result: api.saveResult,
    done: (url: string, state: string) =>
      win.dispatchEvent(new CustomEvent("agentNative.download", { detail: { url, state } })),
    expire: () => {
      now += 301000;
    },
    clicked,
    revokeObjectURL,
  };
}

const editors = ["figcraft", "photocraft"];
it.each(editors)(
  `%s waits for a matching write, handles cancel and failure, and accepts a retry`,
  (id) => {
    const e = editor(id);
    for (const state of ["cancelled", "interrupted", "completed"]) {
      expect(e.begin()).toBe(true);
      expect(e.begin()).toBe(false);
      e.done(e.clicked.at(-2) ?? "blob:export", "completed");
      const url = e.clicked.at(-1)!;
      e.done(url, "progressing");
      expect(e.result()).toBe("");
      e.done(url, state);
      e.done(url, "completed");
      expect(e.result()).toBe(state);
      expect(e.revokeObjectURL).toHaveBeenCalledWith(url);
    }
    expect(e.clicked).toHaveLength(3);
  },
);

it.each(editors)(`%s fails closed without a host and ignores late success`, (id) => {
  const e = editor(id);
  expect(e.begin()).toBe(true);
  e.expire();
  expect(e.result()).toBe("interrupted");
  expect(e.begin()).toBe(true);
  e.done(e.clicked[0]!, "completed");
  expect(e.result()).toBe("");
});

it("requires a verified FigCraft fill, even when the engine accepted the command", async () => {
  const { select, send, postMessage, request } = editor("figcraft").connect();
  const target = select("7");
  const node = (color: string) => ({
    id: 2,
    width: 250,
    height: 175,
    fills: [{ type: "solid", color }],
  });
  for (const color of ["#D9D9D9", "#800080"]) {
    postMessage.mockClear();
    request.mockResolvedValueOnce({}).mockResolvedValueOnce(node(color));
    send(target, { fill: "#800080" });
    await vi.waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith({
        type: "editResult",
        id: "edit",
        ok: color === "#800080",
      }),
    );
    expect(request).toHaveBeenLastCalledWith("node.get", { document: 7, id: 2, depth: 0 });
  }
  select("8");
  send(target, { fill: "#800080" });
  expect(request).toHaveBeenCalledTimes(4);
  expect(postMessage).toHaveBeenLastCalledWith({ type: "editResult", id: "edit", ok: false });
});

it("rechecks PhotoCraft's selection on the draw frame and consumes an edit once", () => {
  const { select, send, postMessage, api } = editor("photocraft").connect();
  send(select("7"), { opacity: 0.45 });
  const target = select("8");
  expect(api.takeEdit()).toBeUndefined();
  expect(postMessage).toHaveBeenLastCalledWith({ type: "editResult", id: "edit", ok: false });
  send(target, { name: "Sky", opacity: 0.45 });
  expect(JSON.parse(api.takeEdit()!)).toEqual({ doc: "8", layer: "2", name: "Sky", opacity: 0.45 });
  expect(api.takeEdit()).toBeUndefined();
  api.finishEdit(true);
  expect(postMessage).toHaveBeenLastCalledWith({ type: "editResult", id: "edit", ok: true });
});

it("reports PhotoCraft start and document changes without selecting a layer", () => {
  const photo = editor("photocraft");
  let guest = photo.connect();
  for (const documentId of [null, "1", "2", null]) {
    guest.api.selected(JSON.stringify({ documentId, item: null }));
    const snapshot = { type: "selection", documentId, item: null };
    expect(guest.postMessage).toHaveBeenLastCalledWith(snapshot, []);
    guest = photo.connect();
    expect(guest.postMessage).toHaveBeenLastCalledWith(snapshot, []);
  }
});

it.each(editors)(
  "%s forwards only the addressed comment and writes the answer to its original thread",
  async (id) => {
    const { receive, api, postMessage, request, select } = editor(id).connect();
    receive({ type: "assistants", assistants: [{ name: "Local", handle: "editor-pi" }] });
    const token = select("7");
    const thread = id === "figcraft" ? "1" : "layer-2";
    postMessage.mockClear();
    api.comment("", "7", thread, "private note");
    expect(postMessage).not.toHaveBeenCalled();
    const text = "@Local Suggest a color";
    api.comment("Local", "7", thread, text);
    expect(postMessage).toHaveBeenCalledTimes(1);
    const message = postMessage.mock.calls[0]![0];
    expect(message.mention.prompt).toContain(text);
    expect(message.mention.prompt).not.toContain("private note");
    expect(message.mention.prompt).not.toContain(token!);
    expect(message.mention.prompt).not.toContain("editTool");
    receive({ type: "result", id: message.id, ok: true });
    select("8");
    request
      .mockResolvedValueOnce({ comments: [{ id: 1, text, replies: [] }] })
      .mockResolvedValueOnce({});
    const reply = { type: "reply", deliveryId: message.mention.deliveryId, text: "Try violet." };
    receive(reply);
    receive(reply);
    if (id === "figcraft") {
      await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
      expect(request).toHaveBeenLastCalledWith("engine.execute", {
        document: 7,
        command: "comment.reply",
        params: { id: 1, author: "Local (assistant)", text: reply.text },
      });
    } else {
      expect(api.response("7", thread)).toContain(reply.text);
      expect(api.response("8", thread)).not.toContain(reply.text);
    }
  },
);
