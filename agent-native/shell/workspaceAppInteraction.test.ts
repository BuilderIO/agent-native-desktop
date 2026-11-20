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
  ["New issue", true, undefined, 2, "tasks-2"],
  ["Open data source", false, undefined, 2],
])(
  "classifies the visible click %s",
  async (label, allowed, role: string | undefined = undefined, copies = 1, app = "analytics") => {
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
    const buttons = Array.from({ length: copies }, () => new Button());
    const button = buttons[0]!;
    vi.stubGlobal("HTMLElement", Element);
    vi.stubGlobal("HTMLButtonElement", Button);
    vi.stubGlobal("HTMLInputElement", class extends Element {});
    vi.stubGlobal("HTMLAnchorElement", class extends Element {});
    vi.stubGlobal("getComputedStyle", () => ({ visibility: "visible", display: "block" }));
    vi.stubGlobal("document", {
      querySelectorAll: (selector: string) => (selector.startsWith("a[href]") ? buttons : []),
    });
    try {
      expect((await workspaceAppInteract(`https://app.test/${app}`, label)).ok).toBe(allowed);
      expect(button.click).toHaveBeenCalledTimes(allowed ? 1 : 0);
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it("opens Decks' Search control and types into its Jump to field", async () => {
  const { searchWorkspaceAppDecks } = await import("./workspaceAppInteraction");
  let opened = false;
  class Field {
    text = "";
    get value() {
      return this.text;
    }
    set value(value: string) {
      this.text = value;
    }
    getBoundingClientRect() {
      return { width: 250, height: 40 };
    }
    closest() {
      return null;
    }
    dispatchEvent = vi.fn();
  }

  const field = new Field();
  const click = vi.fn(() => {
    opened = true;
  });
  vi.stubGlobal("HTMLInputElement", Field);
  vi.stubGlobal(
    "InputEvent",
    class {
      type: string;
      constructor(type: string) {
        this.type = type;
      }
    },
  );
  vi.stubGlobal("getComputedStyle", () => ({ display: "block", visibility: "visible" }));
  vi.stubGlobal("document", {
    documentElement: {},
    querySelectorAll: (selector: string) =>
      selector === 'button,[role="button"]'
        ? [
            {
              getBoundingClientRect: () => ({ width: 100, height: 40 }),
              closest: () => null,
              getAttribute: () => "Search",
              click,
            },
          ]
        : opened
          ? [field]
          : [],
  });
  vi.stubGlobal(
    "MutationObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  try {
    expect(await searchWorkspaceAppDecks("onboarding")).toBe(true);
    expect(click).toHaveBeenCalledOnce();
    expect(field.value).toBe("onboarding");
    expect(field.dispatchEvent).toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([
  ["find my decks about onboarding", "onboarding"],
  ["search decks for Q3 launch", "Q3 launch"],
  ["show presentations named 'Board update'", "Board update"],
  ["make a deck about onboarding", undefined],
  ["show my decks", undefined],
])("retains the Decks search query from %s", async (message, query) => {
  const { workspaceAppDecksQuery } = await import("./workspaceAppInteraction");
  expect(workspaceAppDecksQuery(message)).toBe(query);
});

it.each([
  [
    "https://app.test/calendar-2?date=2026-11-18&view=week",
    "https://app.test/calendar-2/day/2026/11/19",
    "https://app.test/calendar-2?date=2026-11-19&view=day",
  ],
  [
    "https://app.test/calendar-2/home?account=qa",
    "https://app.test/calendar-2/day/2026/11/19?eventId=pto",
    "https://app.test/calendar-2/home?account=qa&eventId=pto&date=2026-11-19&view=day",
  ],
  [
    "https://app.test/calendar-2/settings",
    "https://app.test/calendar-2/day/2026/11/19",
    "https://app.test/calendar-2/day/2026/11/19",
  ],
])("keeps a warm Calendar on its mounted grid route: %s", async (current, target, expected) => {
  const { workspaceAppNavigationUrl } = await import("./workspaceAppInteraction");
  expect(workspaceAppNavigationUrl("https://app.test/calendar-2", current, target)).toBe(expected);
});
