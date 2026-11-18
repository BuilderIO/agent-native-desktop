import { expect, it, vi } from "vite-plus/test";
import { workspaceAppInteract } from "./workspaceAppInteraction";

it.each([
  [
    "[Demo] Public Data Read-only sample data bundled with the app. No warehouse needed. Demo | sample",
    true,
  ],
  ["Open data source", true],
  ["No", false],
  ["Send", false],
  ["Delete draft", false],
  ["Post", false],
  ["Approve", false],
  ["Delete", false, "option"],
  ["Send", false, "option"],
  ["Post", false, "option"],
  ["Approve", false, "option"],
  ["Save", false],
])(
  "classifies the visible click %s",
  async (label, allowed, role: string | undefined = undefined) => {
    class Element {
      innerText = label;
      getAttribute(name: string) {
        return name === "aria-label" ? label : name === "role" ? (role ?? null) : null;
      }
      getBoundingClientRect() {
        return { width: 200, height: 40 };
      }
      closest(selector: string) {
        return selector.startsWith("button") ? this : null;
      }
      matches() {
        return role === "option";
      }
      querySelectorAll() {
        return [];
      }
      focus() {}
      click = vi.fn();
    }
    class Button extends Element {
      type = "button";
      form = null;
    }
    const button = new Button();
    vi.stubGlobal("HTMLElement", Element);
    vi.stubGlobal("HTMLButtonElement", Button);
    vi.stubGlobal("HTMLInputElement", class extends Element {});
    vi.stubGlobal("HTMLAnchorElement", class extends Element {});
    vi.stubGlobal("getComputedStyle", () => ({ visibility: "visible", display: "block" }));
    vi.stubGlobal("document", {
      querySelectorAll: (selector: string) => (selector.startsWith("a[href]") ? [button] : []),
    });
    try {
      expect((await workspaceAppInteract("https://app.test/analytics", label)).ok).toBe(allowed);
      expect(button.click).toHaveBeenCalledTimes(allowed ? 1 : 0);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);
