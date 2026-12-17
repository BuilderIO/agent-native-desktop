import { catalogEditor } from "./EditorThemeGuest.ts";

type Block = { index: number; text: string };
type Match = { slide: number; shape: number | null; para: number; start: number; end: number };
type Editor = {
  execute(command: string, args: object): Promise<unknown>;
  request(method: string, args: object): Promise<unknown>;
  docInspect(args: object): Promise<Record<string, unknown>>;
};
type Edit = { id: string; find?: string; text?: string };
type Adapter = {
  read(api: Editor): Promise<{ truncated: boolean; elements: object[]; selection?: string }>;
  // Applies one verified change and returns how many undo steps it left.
  update(api: Editor, edit: Edit): Promise<number>;
};

// Serialized into the offline guest. The host talks to it over one private port, and
// every request carries the target this frame last announced, so a replaced or hidden
// document refuses it. Each Craft app gets a small adapter over its own engine API;
// the port, the target and the all-or-none batch are shared.
function installAgent(origin: string, id: string) {
  if (window.parent === window) return;
  const globals = window as unknown as Record<string, Editor | undefined>;
  const maxItems = 500;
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

  function element(key: string, type: string, text: string) {
    return {
      id: key,
      type,
      text: text.slice(0, maxText),
      textLength: text.length,
      textTruncated: text.length > maxText,
    };
  }

  async function blocks(api: Editor) {
    return (await api.docInspect({})).blocks as Block[];
  }

  const word: Adapter = {
    async read(api) {
      const all = await blocks(api);
      return {
        truncated: all.length > maxItems,
        elements: all
          .slice(0, maxItems)
          .map((block) => element("b" + block.index, "paragraph", block.text)),
      };
    },
    // Each change is checked against the document before and after it.
    async update(api, edit) {
      const { find, text } = edit;
      if (!find || typeof text !== "string" || !text || text.includes("\n")) throw new Error();
      const before = await blocks(api);
      const block = before.find((item) => "b" + item.index === edit.id);
      const count = before.reduce((n, item) => n + item.text.split(find).length - 1, 0);
      if (!block || count !== 1 || !block.text.includes(find)) throw new Error();
      await api.execute("select.text", { text: find, occurrence: 1 });
      if (((await api.docInspect({})).selection as { text?: string } | undefined)?.text !== find)
        throw new Error();
      await api.execute("text.insert", { text });
      const after = (await blocks(api)).find((item) => item.index === block.index);
      if (after?.text !== block.text.replace(find, () => text)) throw new Error();
      return 1;
    },
  };

  const slideTitles = async (api: Editor) =>
    (await api.docInspect({})).slides as { index: number; title: string }[];
  const found = async (api: Editor, text: string) =>
    (await api.execute("text.find", { text, matchCase: true })) as Match[];

  // The slides' titles are the readable elements; any text of one slide can be swapped.
  const deck: Adapter = {
    async read(api) {
      const slides = await slideTitles(api);
      return {
        truncated: slides.length > maxItems,
        elements: slides
          .slice(0, maxItems)
          .map((slide) => element("s" + slide.index, "slide", slide.title)),
      };
    },
    async update(api, edit) {
      const { find, text } = edit;
      if (!find || typeof text !== "string" || !text || text.includes("\n")) throw new Error();
      const matches = await found(api, find);
      const [match] = matches;
      if (matches.length !== 1 || !match || "s" + match.slide !== edit.id) throw new Error();
      const result = (await api.execute("text.replace", {
        text: find,
        with: text,
        matchCase: true,
        at: match,
      })) as { replaced?: number };
      if (result.replaced !== 1) throw new Error();
      const again = await found(api, text);
      const same = again.some(
        (item) =>
          item.slide === match.slide &&
          item.shape === match.shape &&
          item.para === match.para &&
          item.start === match.start,
      );
      if (!same) throw new Error();
      return 1;
    },
  };

  const address = /^[A-Z]{1,3}[1-9][0-9]{0,6}$/;
  const columns = (letters: string) =>
    [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
  const cellName = (column: number, row: number) => {
    let name = "";
    for (let n = column; n > 0; n = Math.floor((n - 1) / 26))
      name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
    return name + row;
  };
  const cellInput = async (api: Editor, cell: string) =>
    String(((await api.request("cell.get", { cell })) as { input?: unknown }).input ?? "");

  // The active sheet's used range, one element per filled cell (id = its address, text =
  // what was typed into it, so a formula reads as a formula). An edit writes one cell.
  const grid: Adapter = {
    async read(api) {
      const book = await api.docInspect({});
      const sheets = book.sheets as { usedRange: string | null }[];
      const range = /^([A-Z]+)([0-9]+):([A-Z]+)([0-9]+)$/.exec(
        sheets[book.activeSheet as number]?.usedRange ?? "",
      );
      const elements: object[] = [];
      let truncated = false;
      if (range) {
        const [c1, r1, c2, r2] = [columns(range[1]!), +range[2]!, columns(range[3]!), +range[4]!];
        for (let row = r1; row <= r2 && !truncated; row += 1)
          for (let column = c1; column <= c2; column += 1) {
            const cell = cellName(column, row);
            const input = await cellInput(api, cell);
            if (!input) continue;
            if (elements.length >= maxItems) {
              truncated = true;
              break;
            }
            elements.push(element(cell, "cell", input));
          }
      }
      return { truncated, elements, selection: String(book.selection ?? "") };
    },
    // find is the cell's current input (compare-and-set) and text is its new input.
    async update(api, edit) {
      const { find, text } = edit;
      if (!address.test(edit.id) || typeof text !== "string" || text.includes("\n"))
        throw new Error();
      if (find !== undefined && (await cellInput(api, edit.id)) !== find) throw new Error();
      await api.execute("cell.set", { cell: edit.id, input: text });
      if ((await cellInput(api, edit.id)) !== text) throw new Error();
      return 1;
    },
  };

  const adapter = { wordcraft: word, deckcraft: deck, gridcraft: grid }[id as "wordcraft"];

  // Any miss undoes every change of the batch, so the result is all of it or none of it.
  async function update(api: Editor, edits: Edit[]): Promise<boolean> {
    let done = 0;
    try {
      for (const edit of edits) done += await adapter.update(api, edit);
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
        if (data.type === "readElements") return reply(true, await adapter.read(api));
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
  if (editor?.id !== "wordcraft" && editor?.id !== "deckcraft" && editor?.id !== "gridcraft")
    return "";
  const target = JSON.stringify(origin).replaceAll("<", "\\u003c");
  return `<script>(${installAgent.toString()})(${target},${JSON.stringify(editor.id)});</script>`;
}
