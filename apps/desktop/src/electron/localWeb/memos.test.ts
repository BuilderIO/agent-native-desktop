// @effect-diagnostics nodeBuiltinImport:off -- Runs the page script against a stand-in document.
import * as NodeVM from "node:vm";
import { expect, it } from "vite-plus/test";
import { isLocalWebEditable, isLocalWebId } from "@t3tools/shared/localWebApps";
import { journalScript, largerTextStyle, memos } from "./memos.ts";

const context = {
  socket: "/tmp/anw-x/s",
  profile: "/profile",
  runtime: "/runtime",
  secret: "secret",
};

it("pins one official release per architecture by archive and by binary", () => {
  for (const arch of ["arm64", "x64"] as const) {
    const release = memos.release[arch]!;
    expect(release.url).toBe(
      `https://github.com/usememos/memos/releases/download/26.11.3/memos_26.11.3_darwin_${arch === "x64" ? "amd64" : "arm64"}.tar.gz`,
    );
    expect(release.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(release.entrySha256).toMatch(/^[a-f0-9]{64}$/);
    expect(release.bytes).toBeGreaterThan(1_000_000);
    expect(release.extract).toEqual([release.entry]);
  }
});

it("serves only over a private socket and keeps notes and settings inside the profile", () => {
  const args = memos.run.args(context);
  expect(args[args.indexOf("--unix-sock") + 1]).toBe(context.socket);
  expect(args[args.indexOf("--data") + 1]).toBe("/profile/data");
  expect(args[args.indexOf("--driver") + 1]).toBe("sqlite");
  expect(args[args.indexOf("--config-dir") + 1]).toBe("/profile/config");
  expect(args[args.indexOf("--config-apply") + 1]).toBe("off");
  // No TCP address, port, external URL or database server is ever configured.
  for (const flag of ["--addr", "--port", "--dsn", "--instance-url"])
    expect(args).not.toContain(flag);
  expect(memos.run.folders).toEqual(["data", "config"]);
  expect(memos.run.ready).toBe("/healthz");
  expect(memos.run.env).toBeUndefined();
});

it("registers only a manifest id the launcher knows, with Get hidden until it can be edited", () => {
  expect(isLocalWebId(memos.id)).toBe(true);
  expect(isLocalWebEditable(memos.id)).toBe(false);
});

it("ships two starter mods that only add to the page", () => {
  expect(memos.mods?.map((mod) => mod.id)).toEqual(["journal-shortcut", "larger-text"]);
  expect(memos.mods?.[0]?.script).toBe(journalScript);
  expect(memos.mods?.[1]?.style).toBe(largerTextStyle);
  expect(largerTextStyle).toBe("html { font-size: 112.5%; }\n");
});

function page(initial: string, visible = true) {
  const handlers: Array<(event: Record<string, unknown>) => void> = [];
  const events: unknown[] = [];
  const field = {
    value: initial,
    offsetParent: visible ? {} : null,
    disabled: false,
    readOnly: false,
    dispatchEvent: (event: unknown) => events.push(event),
    focus: () => {},
    setSelectionRange: () => {},
  };
  class Today extends Date {
    constructor() {
      super(2026, 11, 4, 9);
    }
  }
  class TextArea {
    set value(next: string) {
      field.value = next;
    }
  }
  NodeVM.runInNewContext(journalScript, {
    document: {
      addEventListener: (_: string, handler: (event: Record<string, unknown>) => void) =>
        handlers.push(handler),
      querySelectorAll: () => [field],
    },
    HTMLTextAreaElement: TextArea,
    Event: class {
      readonly type: string;
      constructor(type: string) {
        this.type = type;
      }
    },
    Date: Today,
  });
  const press = (init: Record<string, unknown>) => {
    let prevented = false;
    handlers[0]!({ preventDefault: () => (prevented = true), ...init });
    return prevented;
  };
  return { field, events, press };
}

it("adds today's journal tag once on Option J and tells the editor about it", () => {
  const { field, events, press } = page("Ideas");
  expect(press({ code: "KeyJ", altKey: true })).toBe(true);
  expect(field.value).toBe("Ideas\n#journal/2026-12-04 ");
  expect(events).toHaveLength(1);
  press({ code: "KeyJ", altKey: true });
  expect(field.value).toBe("Ideas\n#journal/2026-12-04 ");
});

it("leaves other keys, other modifiers and hidden editors alone", () => {
  const typing = page("");
  expect(typing.press({ code: "KeyJ", altKey: false })).toBe(false);
  expect(typing.press({ code: "KeyJ", altKey: true, metaKey: true })).toBe(false);
  expect(typing.press({ code: "KeyK", altKey: true })).toBe(false);
  expect(typing.field.value).toBe("");
  const hidden = page("", false);
  expect(hidden.press({ code: "KeyJ", altKey: true })).toBe(false);
  expect(hidden.field.value).toBe("");
});

function richPage(text: string) {
  const handlers: Array<(event: Record<string, unknown>) => void> = [];
  const timers: Array<() => void> = [];
  const commands: Array<[string, boolean, string]> = [];
  const caret = { rangeCount: 1, isCollapsed: true, anchorNode: null as unknown };
  const body = {};
  const other = { contains: () => false, closest: () => null };
  const field = {
    isContentEditable: true,
    isConnected: true,
    offsetParent: {},
    textContent: text,
    lastElementChild: null,
    tagName: "DIV",
    contains: (node: unknown) => node === field || node === body,
    focus: () => {
      doc.activeElement = field;
    },
    closest: () => field,
  };
  caret.anchorNode = field;
  const doc = {
    activeElement: field as unknown,
    addEventListener: (_: string, handler: (event: Record<string, unknown>) => void) =>
      handlers.push(handler),
    querySelectorAll: () => [field],
    execCommand: (...args: [string, boolean, string]) => commands.push(args),
  };
  class Today extends Date {
    constructor() {
      super(2026, 11, 4, 9);
    }
  }
  NodeVM.runInNewContext(journalScript, {
    document: doc,
    getSelection: () => ({
      ...caret,
      selectAllChildren: () => {},
      collapseToEnd: () => {},
    }),
    setTimeout: (callback: () => void) => timers.push(callback),
    HTMLTextAreaElement: Object,
    Event: Object,
    Date: Today,
  });
  const press = () => {
    let prevented = false;
    handlers[0]!({ code: "KeyJ", altKey: true, preventDefault: () => (prevented = true) });
    return prevented;
  };
  return { field, doc, other, caret, commands, timers, press };
}

it("types the tag into Memos' rich text editor through the browser's own editing command", () => {
  const { commands, timers, press } = richPage("Ideas");
  expect(press()).toBe(true);
  expect(commands).toEqual([]);
  timers.forEach((run) => run());
  expect(commands).toEqual([["insertText", false, " #journal/2026-12-04 "]]);
});

it("adds no leading gap to an empty editor and never adds the tag twice", () => {
  const empty = richPage("");
  empty.press();
  empty.timers.forEach((run) => run());
  expect(empty.commands).toEqual([["insertText", false, "#journal/2026-12-04 "]]);
  const tagged = richPage("Done #journal/2026-12-04 ");
  tagged.press();
  tagged.timers.forEach((run) => run());
  expect(tagged.commands).toEqual([]);
});

it("writes nothing if focus, the selection or the editor changes before the delayed command", () => {
  const moved = richPage("Ideas");
  moved.press();
  moved.doc.activeElement = moved.other;
  moved.timers.forEach((run) => run());
  const ranged = richPage("Ideas");
  ranged.press();
  ranged.caret.isCollapsed = false;
  ranged.timers.forEach((run) => run());
  const elsewhere = richPage("Ideas");
  elsewhere.press();
  elsewhere.caret.anchorNode = elsewhere.other;
  elsewhere.timers.forEach((run) => run());
  const detached = richPage("Ideas");
  detached.press();
  detached.field.isConnected = false;
  detached.timers.forEach((run) => run());
  const empty = richPage("Ideas");
  empty.press();
  empty.caret.rangeCount = 0;
  empty.timers.forEach((run) => run());
  for (const run of [moved, ranged, elsewhere, detached, empty]) expect(run.commands).toEqual([]);
});
