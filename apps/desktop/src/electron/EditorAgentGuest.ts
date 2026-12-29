import { catalogEditor } from "./EditorThemeGuest.ts";

type Block = { index: number; text: string };
type Match = { slide: number; shape: number | null; para: number; start: number; end: number };
type Editor = {
  execute(command: string, args: object): Promise<unknown>;
  request(method: string, args: object): Promise<unknown>;
  docInspect(args: object): Promise<Record<string, unknown>>;
};
type Edit = { id: string; find?: string; text?: string };
// One write the batch issued, recorded before the write runs, so a write whose read-back fails is
// still known. Each check looks only at the place the write changed.
type Step = {
  reverted(): Promise<boolean>;
  // Puts the old text back only while the place still holds the agent's text.
  revert(): Promise<boolean>;
};
type Read = { truncated: boolean; elements: object[]; selection?: string };
type Adapter = {
  read(api: Editor): Promise<Read & { seen?: Map<string, string> }>;
  // The document part a read was taken from, such as the active sheet. A later write must match it.
  part?(api: Editor): Promise<string>;
  // Applies one verified change, calling record before it writes.
  update(
    api: Editor,
    edit: Edit,
    record: (step: Step) => void,
    seen?: Map<string, string>,
  ): Promise<void>;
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
  // Trusted input since the frame loaded; a batch that sees it change never undoes blindly.
  let inputs = 0;
  // What the last read saw: its document part and, for a sheet, the inputs. It outlives target
  // refreshes, because the host adopts a new target on its own after a tab switch. A failed batch
  // spends it, so the agent reads again before its next write.
  let lastRead: { part?: string; seen?: Map<string, string>; spent?: boolean } | undefined;

  function refresh() {
    // oxlint-disable-next-line effecttsgo/crypto-random-uuid -- An unguessable per-frame capability for the private port.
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
    async update(api, edit, record) {
      const { find, text } = edit;
      if (!find || typeof text !== "string" || !text || text.includes("\n")) throw new Error();
      const before = await blocks(api);
      const block = before.find((item) => "b" + item.index === edit.id);
      const count = before.reduce((n, item) => n + item.text.split(find).length - 1, 0);
      if (!block || count !== 1 || !block.text.includes(find)) throw new Error();
      await api.execute("select.text", { text: find, occurrence: 1 });
      if (((await api.docInspect({})).selection as { text?: string } | undefined)?.text !== find)
        throw new Error();
      const written = block.text.replace(find, () => text);
      const current = async () =>
        (await blocks(api)).find((item) => item.index === block.index)?.text;
      // What the write left in the block, which an autocorrect can make differ from `written`.
      let produced = written;
      record({
        reverted: async () => (await current()) === block.text,
        // Swaps the whole block back only while it still holds exactly what the write left.
        async revert() {
          const now = await blocks(api);
          const copies = now.reduce((n, item) => n + item.text.split(produced).length - 1, 0);
          if (!produced || copies !== 1 || (await current()) !== produced) return false;
          await api.execute("select.text", { text: produced, occurrence: 1 });
          const selected = (await api.docInspect({})).selection as { text?: string } | undefined;
          if (selected?.text !== produced) return false;
          await api.execute("text.insert", { text: block.text });
          return (await current()) === block.text;
        },
      });
      await api.execute("text.insert", { text });
      produced = (await current()) ?? "";
      if (produced !== written) throw new Error();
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
    async update(api, edit, record) {
      const { find, text } = edit;
      if (!find || typeof text !== "string" || !text || text.includes("\n")) throw new Error();
      const matches = await found(api, find);
      const [match] = matches;
      if (matches.length !== 1 || !match || "s" + match.slide !== edit.id) throw new Error();
      const at = async (value: string) =>
        (await found(api, value)).find(
          (item) =>
            item.slide === match.slide &&
            item.shape === match.shape &&
            item.para === match.para &&
            item.start === match.start,
        );
      record({
        reverted: async () => !!(await at(find)),
        async revert() {
          const placed = await at(text);
          if (!placed) return false;
          const result = (await api.execute("text.replace", {
            text,
            with: find,
            matchCase: true,
            at: placed,
          })) as { replaced?: number };
          return result.replaced === 1 && !!(await at(find));
        },
      });
      const result = (await api.execute("text.replace", {
        text: find,
        with: text,
        matchCase: true,
        at: match,
      })) as { replaced?: number };
      if (result.replaced !== 1 || !(await at(text))) throw new Error();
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
  // A sparse sheet's used range can span millions of empty cells; stop scanning well before that.
  const maxScan = 20_000;
  const grid: Adapter = {
    async part(api) {
      const book = await api.docInspect({});
      const active = book.activeSheet as number;
      const sheet = (book.sheets as { name?: unknown }[])[active];
      return JSON.stringify([active, String(sheet?.name ?? "")]);
    },
    async read(api) {
      const book = await api.docInspect({});
      const sheets = book.sheets as { usedRange: string | null }[];
      const range = /^([A-Z]+)([0-9]+):([A-Z]+)([0-9]+)$/.exec(
        sheets[book.activeSheet as number]?.usedRange ?? "",
      );
      const selection = String(book.selection ?? "");
      const elements: object[] = [];
      const seen = new Map<string, string>();
      let truncated = false;
      if (range) {
        const [c1, r1, c2, r2] = [columns(range[1]!), +range[2]!, columns(range[3]!), +range[4]!];
        scan: for (let row = r1; row <= r2; row += 1)
          for (let column = c1; column <= c2; column += 1) {
            if (seen.size >= maxScan) {
              truncated = true;
              break scan;
            }
            const cell = cellName(column, row);
            const input = await cellInput(api, cell);
            seen.set(cell, input);
            if (!input) continue;
            if (elements.length >= maxItems) {
              truncated = true;
              break scan;
            }
            elements.push(element(cell, "cell", input));
          }
      }
      // A selected empty cell is listed too, so it reads as empty rather than missing.
      if (address.test(selection) && !seen.get(selection)) {
        const input = await cellInput(api, selection);
        seen.set(selection, input);
        if (!input) elements.push(element(selection, "cell", ""));
      }
      return { truncated, elements, selection, seen };
    },
    // find is the cell's current input (compare-and-set) and text is its new input. Without find,
    // a cell the last read saw must still hold what it saw.
    async update(api, edit, record, seen) {
      const { find, text } = edit;
      if (!address.test(edit.id) || typeof text !== "string" || text.includes("\n"))
        throw new Error();
      const before = await cellInput(api, edit.id);
      if (find !== undefined && before !== find) throw new Error();
      const read = seen?.get(edit.id);
      if (find === undefined && read !== undefined && before !== read) throw new Error();
      const holds = async (value: string) => (await cellInput(api, edit.id)) === value;
      // What the write left in the cell, which the engine may store differently than asked.
      let produced = text;
      record({
        reverted: () => holds(before),
        // Puts the old input back only while the cell still holds exactly what the write left.
        async revert() {
          if (!(await holds(produced))) return false;
          await api.execute("cell.set", { cell: edit.id, input: before });
          return holds(before);
        },
      });
      await api.execute("cell.set", { cell: edit.id, input: text });
      produced = await cellInput(api, edit.id);
      if (produced !== text) throw new Error();
    },
  };

  type Body = {
    name: string;
    bbox: { min: number[]; max: number[] };
    volume_mm3: number;
    faces: number;
    closed: boolean;
  };
  type Design = { undo: number; active_sketch: unknown };
  type Change = {
    warning: string | null;
    created_bodies: string[];
    changed_bodies: string[];
    removed_bodies: string[];
  };
  const bodies = async (api: Editor) =>
    ((await api.execute("inspect.measure", {})) as { bodies: Body[] }).bodies;
  const design = async (api: Editor) => (await api.execute("document.inspect", {})) as Design;
  const millimetres = (value: number) => Number(value.toFixed(3));
  function describeBody(body: Body) {
    const size = body.bbox.max.map((value, axis) => millimetres(value - body.bbox.min[axis]!));
    return (
      size.join(" x ") +
      " mm from (" +
      body.bbox.min.map(millimetres).join(", ") +
      "), volume " +
      millimetres(body.volume_mm3) +
      " mm3, " +
      body.faces +
      " faces, " +
      (body.closed ? "closed" : "open")
    );
  }

  const solid: Adapter = {
    async read(api) {
      const all = await bodies(api);
      return {
        truncated: all.length > maxItems,
        elements: all.slice(0, maxItems).map((body) => ({
          ...element(body.name, "body", describeBody(body)),
          min: body.bbox.min.map(millimetres),
          max: body.bbox.max.map(millimetres),
          volumeMm3: millimetres(body.volume_mm3),
          faces: body.faces,
          closed: body.closed,
        })),
      };
    },
    async part(api) {
      const list = (await api.execute("document.list", {})) as { active_document_id: string };
      return list.active_document_id;
    },
    // Existing solids are changed only through cad() below.
    async update() {
      throw new Error();
    },
  };

  type Cad = {
    action?: "box" | "cylinder" | "cut" | "exportStep";
    body?: string;
    size?: number[];
    diameter?: number;
    height?: number;
    position?: number[];
    axis?: "X" | "Y" | "Z";
    fileName?: string;
  };
  const failed = (detail: string) => ({ ok: false, detail });
  // One checked SolidCraft step. A step that fails its check, or can't be read back, is undone
  // only while it is the single new undo step of the same design and the person has not typed or
  // clicked, so their own work is never undone.
  async function cad(
    api: Editor,
    step: Cad,
    part?: string,
  ): Promise<{ ok: boolean; detail: string }> {
    const typed = inputs;
    // SolidCraft opens on its Start page, which covers the design these steps change.
    const list = (await api.execute("document.list", {})) as {
      start_page?: boolean;
      active_document_id: string;
    };
    // The person may switch designs or type while SolidCraft answers; asked again before each write.
    const unchanged = async () =>
      inputs === typed && (await solid.part!(api)) === part && inputs === typed;
    const moved =
      "The design changed while preparing this step. Read it again. Nothing was changed.";
    if (list.active_document_id !== part) return failed(moved);
    if (list.start_page)
      await api.execute("document.activate", { document_id: list.active_document_id });
    const before = await bodies(api);
    if (step.action === "exportStep") {
      if (!before.length) return failed("There is no body to export.");
      if (!(await unchanged())) return failed(moved);
      const name = (step.fileName ?? "model").replace(/[^\w .-]/g, "-").replace(/\.ste?p$/i, "");
      await api.execute("file.export_step", { path: "/downloads/" + name + ".step" });
      return {
        ok: true,
        detail:
          "Sent " +
          name +
          ".step (" +
          before.length +
          (before.length === 1 ? " body" : " bodies") +
          ") to the app's save step. Ask the person to confirm where it was saved.",
      };
    }
    const start = await design(api);
    if (start.active_sketch) return failed("Finish the open sketch first.");
    const axis = step.axis ?? "Z";
    const target = before.find((body) => body.name === step.body);
    let command: string;
    let args: object;
    if (step.action === "box") {
      if (!step.size) return failed("A box needs size [x, y, z].");
      const [length, width, height] = step.size;
      command = "solid.box";
      args = { length, width, height, corner: step.position ?? [0, 0, 0], operation: "new" };
    } else if (step.action === "cylinder") {
      if (!step.diameter || !step.height) return failed("A cylinder needs diameter and height.");
      command = "solid.cylinder";
      args = {
        diameter: step.diameter,
        height: step.height,
        base: step.position ?? [0, 0, 0],
        axis,
        operation: "new",
      };
    } else if (step.action === "cut") {
      if (!target) return failed("No body has that name. Read the design again.");
      if (!step.diameter || !step.position)
        return failed("A through-cut needs body, diameter and position.");
      const along = "XYZ".indexOf(axis);
      const base = [...step.position];
      base[along] = target.bbox.min[along]! - 1;
      command = "solid.cylinder";
      args = {
        diameter: step.diameter,
        height: target.bbox.max[along]! - target.bbox.min[along]! + 2,
        base,
        axis,
        operation: "cut",
        targets: [target.name],
      };
    } else return failed("Unsupported action.");
    if (step.action !== "cut" && step.body) {
      if (target) return failed("A body with that name already exists.");
      args = { ...args, body_name: step.body };
    }
    if (!(await unchanged())) return failed(moved);
    let made: Body | undefined;
    let problem = "";
    // Everything after the write stays in here: a failed read-back must not look like no change.
    try {
      const change = (await api.execute(command, args)) as Change;
      if (change.warning) problem = String(change.warning).slice(0, 300);
      else if (change.removed_bodies.length) problem = "The step would remove a body.";
      else if (step.action === "cut" && change.created_bodies.length)
        problem = "The cut would split the body.";
      else {
        const name = step.action === "cut" ? target!.name : change.created_bodies[0];
        made = (await bodies(api)).find((body) => body.name === name);
        if (!made) problem = "The body was not found after the step.";
        else if ((await solid.part!(api)) !== part)
          problem = "The open design changed during the step.";
        else if (step.action === "cut" && !(made.volume_mm3 < target!.volume_mm3 - 1e-6))
          problem = "The cut removed no material.";
      }
    } catch (error) {
      problem = String((error as Error).message ?? error).slice(0, 300);
    }
    if (!problem)
      return {
        ok: true,
        detail:
          (step.action === "cut" ? "Cut through " : "Created ") +
          made!.name +
          ": " +
          describeBody(made!) +
          ". One undo step in SolidCraft reverts it.",
      };
    try {
      if ((await solid.part!(api)) === part) {
        const { undo } = await design(api);
        if (undo <= start.undo) return failed(problem + " Nothing was changed.");
        if (undo === start.undo + 1 && (await unchanged())) {
          await api.execute("edit.undo", {});
          if ((await design(api)).undo <= start.undo)
            return failed(problem + " The step was undone.");
        }
      }
    } catch {
      // SolidCraft can't say what happened, so report the change as possible.
    }
    lastRead = { ...lastRead, spent: true };
    return failed(
      problem +
        " The change may still be in the design. Read the design again before doing anything else.",
    );
  }

  const adapter = { wordcraft: word, deckcraft: deck, gridcraft: grid, solidcraft: solid }[
    id as "wordcraft"
  ];

  // Rolls back every write of a failed batch, read-back failures included; resolves whether all
  // are back. Undo only while nobody else has typed, checking each undo restored its own write;
  // otherwise a write is put back by hand only where it is untouched, so the person's edits stay.
  async function rollback(steps: Step[], start: number) {
    let undoing = inputs === start;
    let clean = true;
    for (const step of steps.reverse()) {
      if (await step.reverted().catch(() => false)) continue;
      // With no other input since the batch began, the newest undo step is this write, even one
      // the engine stored differently than asked (its read-back failed).
      if (undoing) {
        await engine()
          .execute("edit.undo", {})
          .catch(() => undefined);
        if (inputs === start && (await step.reverted().catch(() => false))) continue;
        undoing = false;
        if (await step.reverted().catch(() => false)) continue;
      }
      if (!(await step.revert().catch(() => false))) clean = false;
    }
    return clean;
  }
  const engine = () => globals[id]!;
  async function update(edits: Edit[], seen?: Map<string, string>): Promise<boolean> {
    const start = inputs;
    const steps: Step[] = [];
    try {
      for (const edit of edits)
        await adapter.update(engine(), edit, (step) => steps.push(step), seen);
      if (seen) for (const edit of edits) seen.set(edit.id, edit.text!);
      return true;
    } catch {
      if (!(await rollback(steps, start)) && lastRead) lastRead.spent = true;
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
        (data?.type !== "readElements" &&
          data?.type !== "updateElements" &&
          !(data?.type === "cadEdit" && id === "solidcraft")) ||
        !api ||
        !target ||
        data.target !== target ||
        // oxlint-disable-next-line effecttsgo/global-date -- The host and isolated frame compare wall-clock expiry.
        !(Date.now() < data.expires) ||
        !visible ||
        busy ||
        document.getElementById(id + "_loading")
      )
        return reply(false);
      busy = true;
      try {
        const read = lastRead;
        const part = adapter.part ? await adapter.part(api) : undefined;
        if (data.type === "readElements") {
          const { seen, ...result } = await adapter.read(api);
          lastRead = { ...(part !== undefined && { part }), ...(seen && { seen }) };
          return reply(true, result);
        }
        // A write goes only to the document part its read saw, such as the same sheet.
        if (read && (read.spent || read.part !== part))
          return reply(
            false,
            data.type === "cadEdit"
              ? { detail: "Read the design again before the next change. Nothing was changed." }
              : undefined,
          );
        if (data.type === "cadEdit") {
          const { ok, detail } = await cad(api, data.edit, part);
          return reply(ok, { detail });
        }
        return reply(Array.isArray(data.elements) && (await update(data.elements, read?.seen)));
      } catch {
        return reply(false);
      } finally {
        busy = false;
      }
    };
  });
  // A person's own typing or a tab switch may change the document, so earlier reads expire.
  for (const type of ["pointerdown", "keydown"] as const)
    window.addEventListener(
      type,
      (event) => {
        if (!event.isTrusted) return;
        inputs += 1;
        refresh();
      },
      true,
    );
  document.addEventListener("visibilitychange", refresh);
  new IntersectionObserver((entries) => {
    // An app revealed as its install ends reports hidden and shown together. The last one holds.
    visible = !!entries.at(-1)?.isIntersecting;
    refresh();
  }).observe(document.documentElement);
}

export function editorAgentScript(
  url: URL,
  app: { version: string; sha256: string },
  origin: string,
): string {
  const editor = catalogEditor(url, app, origin);
  if (!editor || !["wordcraft", "deckcraft", "gridcraft", "solidcraft"].includes(editor.id))
    return "";
  const target = JSON.stringify(origin).replaceAll("<", "\\u003c");
  return `<script>(${installAgent.toString()})(${target},${JSON.stringify(editor.id)});</script>`;
}
