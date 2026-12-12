// @effect-diagnostics nodeBuiltinImport:off -- Exercise the serialized guest script without desktop bindings.
import * as NodeVM from "node:vm";
import { expect, it, vi } from "vite-plus/test";
import { editorStylesScript } from "./EditorStylesGuest.ts";

const origin = "t3code-dev://app";
const channel = "artcraft:styles";

function editor() {
  const parent = { postMessage: vi.fn() };
  let receive!: (event: object) => void;
  const style = {
    textContent: "",
    isConnected: false,
    sheet: {} as object | null,
    remove: vi.fn(),
  };
  const head = {
    append: vi.fn(() => {
      style.isConnected = true;
    }),
  };
  const createElement = vi.fn(() => style);
  const script = editorStylesScript(origin);
  NodeVM.runInNewContext(script.slice("<script>".length, -"</script>".length), {
    window: {
      parent,
      addEventListener: (name: string, fn: typeof receive) => {
        if (name === "message") receive = fn;
      },
    },
    document: { head, createElement },
  });
  function send(action: string, id: string, css?: unknown, overrides = {}) {
    receive({ source: parent, origin, data: { channel, action, id, css }, ...overrides });
  }
  return { send, style, head, createElement, reply: parent.postMessage };
}

it("accepts one matching apply per handshake from the exact launcher window", () => {
  const { send, createElement, reply } = editor();
  send("hello", "a", "", { source: {} });
  send("hello", "a", "", { origin: "t3code-dev://other" });
  send("hello", "a", "", { data: { channel: "other", action: "hello", id: "a" } });
  send("apply", "a", "body {}");
  expect(reply).not.toHaveBeenCalled();
  send("hello", "a");
  expect(reply).toHaveBeenCalledExactlyOnceWith({ channel, action: "ready", id: "a" }, origin);
  send("apply", "a", "body {}", { source: {} });
  send("apply", "a", "body {}", { origin: "t3code-dev://other" });
  send("apply", "a", {});
  send("hello", "b");
  send("apply", "a", "body {}");
  expect(createElement).not.toHaveBeenCalled();
  send("apply", "b", "body {}");
  send("apply", "b", "");
  expect(reply).toHaveBeenCalledTimes(3);
  expect(reply).toHaveBeenLastCalledWith({ channel, action: "ack", id: "b" }, origin);
});

it("uses only text in one private style node, reports blocked styles and clears on disable", () => {
  const { send, style, createElement, head, reply } = editor();
  const css = 'body::after { content: "</style><script>ignored</script>"; }';
  send("hello", "a");
  send("apply", "a", css);
  expect(createElement).toHaveBeenCalledExactlyOnceWith("style");
  expect(style.textContent).toBe(css);
  send("hello", "b");
  send("apply", "b", "body {}");
  expect(style.textContent).toBe("body {}");
  expect(head.append).toHaveBeenCalledExactlyOnceWith(style);
  style.sheet = null;
  send("hello", "c");
  send("apply", "c", "p {}");
  expect(reply).toHaveBeenLastCalledWith({ channel, action: "error", id: "c" }, origin);
  send("hello", "d");
  send("apply", "d", "");
  expect(style.remove).toHaveBeenCalledOnce();
  expect(reply).toHaveBeenLastCalledWith({ channel, action: "ack", id: "d" }, origin);
});
