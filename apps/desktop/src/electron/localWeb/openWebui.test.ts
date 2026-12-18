// @effect-diagnostics nodeBuiltinImport:off -- Exercise the injected scripts in a separate page context.
import * as NodeBuffer from "node:buffer";
import * as NodeVM from "node:vm";
import { expect, it, vi } from "vite-plus/test";
import { openWebui } from "./openWebui.ts";

it.each([0, 1, 2, 3])("mounts only the enabled response actions (mask %i)", async (mask) => {
  const page = document.implementation.createHTMLDocument();
  const before = "Keep red.\nNext line.\n";
  const after = "Keep blue.\nNext line.\n~~~python\nprint(1)\n~~~\n```../../evil\n<x>\n```";
  const messages = {
    prompt: { childrenIds: ["a", "b", "other"] },
    a: { role: "assistant", parentId: "prompt", content: before },
    b: { role: "assistant", parentId: "prompt", content: after },
    other: { role: "assistant", parentId: "elsewhere", content: "Wrong branch" },
  };
  const fetch = vi.fn(async () => ({
    ok: true,
    json: async () => ({ chat: { history: { messages } } }),
  }));
  const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const show = vi.fn();
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value: show,
  });
  const createObjectURL = vi.fn((_blob: NodeBuffer.Blob) => "blob:test");
  try {
    openWebui.mods?.forEach((mod, i) => {
      if (mask & (1 << i))
        NodeVM.runInNewContext(mod.script!, {
          document: page,
          MutationObserver,
          Option,
          Blob: NodeBuffer.Blob,
          URL: { createObjectURL },
          setTimeout: vi.fn(),
          fetch,
          location: { pathname: "/c/chat" },
        });
    });
    expect(page.body.children).toHaveLength(0);
    page.body.innerHTML =
      '<div id="message-b"><pre><code></code></pre><div class="buttons"><div><button class="next-message-button"></button></div><button class="copy-response-button"></button></div></div>';
    await Promise.resolve();
    expect(fetch).not.toHaveBeenCalled();
    const compare = page.querySelector<HTMLButtonElement>(
      ".next-message-button + [data-compare-answers]",
    );
    const collect = page.querySelector<HTMLButtonElement>(
      ".copy-response-button + [data-collect-code]",
    );
    expect(!!compare).toBe(!!(mask & 1));
    expect(!!collect).toBe(!!(mask & 2));
    if (compare) {
      await compare.onclick!(new PointerEvent("click"));
      expect(show).toHaveBeenCalledOnce();
      expect(page.querySelectorAll("dialog select:first-child option")).toHaveLength(1);
      expect(page.querySelector("del")?.textContent).toBe("red");
      expect(page.querySelector("ins")?.textContent).toBe("blue");
      const mode = page.querySelector<HTMLSelectElement>("dialog select:last-child")!;
      mode.selectedIndex = 1;
      mode.dispatchEvent(new Event("change"));
      expect(page.querySelector("del")?.textContent).toBe("Keep red.\n");
      expect(page.querySelector("x")).toBeNull();
    }
    if (collect) {
      await collect.onclick!(new PointerEvent("click"));
      expect(download).toHaveBeenCalledOnce();
      expect(download.mock.contexts[0]).toMatchObject({ download: "reply-code.md" });
      expect(await createObjectURL.mock.calls[0]![0].text()).toBe(
        "## block-01.py\n\n~~~python\nprint(1)\n~~~\n\n## block-02.txt\n\n~~~\n<x>\n~~~\n",
      );
    }
  } finally {
    Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
    vi.restoreAllMocks();
  }
});
