import { catalogEditor } from "./EditorThemeGuest.ts";

type Block = { index: number; text: string };
type Editor = {
  execute(command: string, args: object): Promise<unknown>;
  docInspect(args: object): Promise<{ blocks: Block[]; selection?: { text?: string } }>;
};

// Serialized into the offline guest. The host talks to it over one private port, and
// every request carries the target this frame last announced, so a replaced or hidden
// document refuses it. Reads return text only; edits are exact, unique passage swaps.
function installAgent(origin: string, id: string) {
  if (window.parent === window) return;
  const globals = window as unknown as Record<string, Editor | undefined>;
  const maxBlocks = 500;
  const maxText = 10_000;
  let port: MessagePort | undefined;
  let target: string | undefined;
  let visible = false;
  let busy = false;

  function refresh() {
    // @effect-diagnostics-next-line cryptoRandomUUID:off -- An unguessable per-frame capability for the private port.
    target = crypto.randomUUID();
    port?.postMessage({ type: "canvas", target }, []);
  }

  async function blocks(api: Editor) {
    return (await api.docInspect({})).blocks;
  }

  async function read(api: Editor) {
    const all = await blocks(api);
    return {
      truncated: all.length > maxBlocks,
      elements: all.slice(0, maxBlocks).map((block) => ({
        id: "b" + block.index,
        type: "paragraph",
        text: block.text.slice(0, maxText),
        textLength: block.text.length,
        textTruncated: block.text.length > maxText,
      })),
    };
  }

  // Each change is checked against the document before and after it. Any miss undoes
  // every change of the batch, so the result is all of it or none of it.
  async function update(
    api: Editor,
    edits: { id: string; find?: string; text?: string }[],
  ): Promise<boolean> {
    let done = 0;
    try {
      for (const edit of edits) {
        const { find, text } = edit;
        if (!find || typeof text !== "string" || !text || text.includes("\n")) throw new Error();
        const before = await blocks(api);
        const block = before.find((item) => "b" + item.index === edit.id);
        const count = before.reduce((n, item) => n + item.text.split(find).length - 1, 0);
        if (!block || count !== 1 || !block.text.includes(find)) throw new Error();
        await api.execute("select.text", { text: find, occurrence: 1 });
        if ((await api.docInspect({})).selection?.text !== find) throw new Error();
        await api.execute("text.insert", { text });
        done += 1;
        const after = (await blocks(api)).find((item) => item.index === block.index);
        if (after?.text !== block.text.replace(find, () => text)) throw new Error();
      }
      return true;
    } catch {
      for (let i = 0; i < done; i += 1) await api.execute("edit.undo", {}).catch(() => undefined);
      return false;
    }
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window.parent || event.origin !== origin) return;
    if (event.data?.channel !== "agent-native:editor" || !event.ports[0]) return;
    port?.close();
    const connection = event.ports[0];
    port = connection;
    refresh();
    connection.onmessage = async ({ data }) => {
      if (port !== connection) return;
      const reply = (ok: boolean, result?: object) =>
        connection.postMessage({ type: "editResult", id: data?.id, ok, data: result }, []);
      const api = globals[id];
      if (
        (data?.type !== "readElements" && data?.type !== "updateElements") ||
        !api ||
        !target ||
        data.target !== target ||
        // @effect-diagnostics-next-line globalDate:off -- The host and isolated frame compare wall-clock expiry.
        !(Date.now() < data.expires) ||
        !visible ||
        busy ||
        document.getElementById(id + "_loading")
      )
        return reply(false);
      busy = true;
      try {
        if (data.type === "readElements") return reply(true, await read(api));
        return reply(Array.isArray(data.elements) && (await update(api, data.elements)));
      } catch {
        return reply(false);
      } finally {
        busy = false;
      }
    };
  });
  // A person's own typing or a tab switch may change the document, so earlier reads expire.
  for (const type of ["pointerdown", "keydown"] as const)
    window.addEventListener(type, (event) => event.isTrusted && refresh(), true);
  document.addEventListener("visibilitychange", refresh);
  new IntersectionObserver(([entry]) => {
    visible = !!entry?.isIntersecting;
    refresh();
  }).observe(document.documentElement);
}

export function editorAgentScript(
  url: URL,
  app: { version: string; sha256: string },
  origin: string,
): string {
  const editor = catalogEditor(url, app, origin);
  if (editor?.id !== "wordcraft") return "";
  const target = JSON.stringify(origin).replaceAll("<", "\\u003c");
  return `<script>(${installAgent.toString()})(${target},${JSON.stringify(editor.id)});</script>`;
}
