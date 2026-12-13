// Runs inside the pinned guest. A port belongs to one explicit selection, never to the active tab.
export function installReview(origin: string) {
  if (window.parent === window) return;
  type NodeInfo = {
    id: number;
    name: string;
    width: number;
    height: number;
    type: string;
    locked: boolean;
  };
  type Thread = { id: number; text: string; replies: { text: string }[] };
  type Api = { request<T>(method: string, params: object): Promise<T> };
  window.addEventListener("message", (event) => {
    if (
      event.source !== window.parent ||
      event.origin !== origin ||
      event.data?.channel !== "figcraft:review"
    )
      return;
    const port = event.ports[0];
    const api = (window as Window & { figcraft?: Api }).figcraft;
    if (!port || !api) return;
    async function capture(editor: Api, connection: MessagePort) {
      const reply = (data: unknown) => connection.postMessage(data, []);
      const doc = await editor.request<{ id: number; selection: number[]; currentPage: number }>(
        "document.inspect",
        { depth: 0 },
      );
      const document = doc.id;
      const [id] = doc.selection;
      if (!Number.isSafeInteger(document) || id === undefined || doc.selection.length !== 1)
        throw Error();
      const get = (node: number) =>
        editor.request<NodeInfo>("node.get", { document, id: node, depth: 32 });
      const execute = <T>(command: string, params: object) =>
        editor.request<T>("engine.execute", { document, command, params });
      const source = await get(id);
      if (
        source.locked ||
        !Number.isFinite(source.width) ||
        source.width <= 0 ||
        source.width > 16000
      )
        throw Error();
      const readComments = () =>
        execute<{ comments: Thread[] }>("comment.list", { frame: id, filter: "open" }).then(
          (r) => r.comments,
        );
      const threads =
        source.type.toLowerCase() === "frame" ? await readComments().catch(() => []) : [];
      const thread = threads.find((t) =>
        [t, ...t.replies].some((m) => /(?:^|\s)@agent\b/i.test(m.text)),
      );
      const image = await editor
        .request<{ data: string }>("ui.render", {
          document,
          ids: [id],
          scale: Math.min(1, 240 / Math.max(source.width, source.height)),
        })
        .catch(() => null);
      const copies = new Map<number, string>();
      let busy = false;
      connection.onmessage = async ({ data }) => {
        if (busy) return;
        busy = true;
        try {
          const active = await editor.request<typeof doc>("document.inspect", { depth: 0 });
          if (active.id !== document || active.currentPage !== doc.currentPage) throw Error();
          const node = data.id;
          if (node !== id && !copies.has(node)) throw Error();
          if (data.action === "export") {
            const layer = await get(node);
            if (layer.width > 8192 || layer.height > 8192 || layer.width * layer.height > 12000000)
              throw Error();
            const { data: png } = await editor.request<{ data: string }>("ui.render", {
              document,
              ids: [node],
              scale: 1,
            });
            if (!png || png.length > 32000000) throw Error();
            reply({ ok: true, png });
            return;
          } else if (data.action === "show") {
            await execute("select.set", { ids: [node] });
            await execute("view.zoomSelection", {});
          } else if (data.action === "discussion" && thread) {
            await execute("comment.open", { id: thread.id });
          } else if (
            data.action === "reply" &&
            thread &&
            typeof data.text === "string" &&
            data.text.trim() &&
            data.text.length <= 2000
          ) {
            const current = (await readComments()).find((t) => t.id === thread.id);
            if (JSON.stringify(current) !== JSON.stringify(thread)) throw Error();
            await execute("comment.reply", { id: thread.id, text: data.text });
          } else if (data.action === "discard" && copies.has(node)) {
            if (JSON.stringify(await get(node)) !== copies.get(node)) throw Error();
            await execute("edit.delete", { ids: [node] });
            copies.delete(node);
          } else if (data.action === "create" && node === id && copies.size === 0) {
            const items: { width: number; fill: string }[] = data.items;
            if (
              !Array.isArray(items) ||
              !items.length ||
              items.length > 3 ||
              items.some(
                (v) =>
                  !Number.isInteger(v.width) ||
                  v.width < 160 ||
                  v.width > 2048 ||
                  typeof v.fill !== "string" ||
                  !/^#[0-9a-f]{6}$/i.test(v.fill),
              )
            )
              throw Error();
            if (JSON.stringify(await get(id)) !== JSON.stringify(source)) throw Error();
            let x = source.width + 48;
            const commands = items.flatMap(({ width, fill }, i) => {
              const dx = x;
              x += width + 48;
              return [
                { command: "edit.duplicate", as: "copy" + i, params: { ids: [id], dx, dy: 0 } },
                {
                  command: "node.set",
                  params: {
                    ids: [{ $ref: "copy" + i, field: "ids/0" }],
                    props: { width, fill, name: source.name + " · " + (i + 1) },
                  },
                },
              ];
            });
            const result = await execute<{ ids: number[] }[]>("command.batch", {
              label: "Create variants",
              commands,
            });
            const ids = items.map((_, i) => result[i * 2]!.ids[0]!);
            for (const copy of ids) copies.set(copy, JSON.stringify(await get(copy)));
            await execute("select.set", { ids });
            await execute("view.zoomSelection", {});
            reply({ ok: true, ids });
            return;
          } else throw Error();
          reply({ ok: true });
        } catch {
          reply({ ok: false });
        } finally {
          busy = false;
        }
      };
      reply({
        ok: true,
        id,
        name: source.name.slice(0, 120),
        width: source.width,
        height: source.height,
        type: source.type,
        thumbnail: image?.data,
        comment: thread
          ? [thread, ...thread.replies]
              .map((m) => m.text)
              .join("\n")
              .slice(-1500)
          : undefined,
      });
    }
    void capture(api, port).catch(() => port.postMessage({ ok: false }));
  });
}
