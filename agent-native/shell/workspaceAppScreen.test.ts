import { expect, it, vi } from "vite-plus/test";
import { workspaceAppScreen } from "./workspaceAppScreen";

function pane(status: string, title: string, activity: string, hidden = false, label = "Status") {
  class Element {
    tagName = "DIV";
    innerText = "";
    childNodes: unknown[] = [];
    attributes: Record<string, string> = {};
    closest(_selector?: string): Element | null {
      return null;
    }
    matches() {
      return false;
    }
    querySelectorAll() {
      return [];
    }
    querySelector() {
      return null;
    }
    getAttribute(name: string) {
      return this.attributes[name] ?? null;
    }
    hasAttribute(name: string) {
      return name in this.attributes;
    }
    getBoundingClientRect() {
      return { width: 800, height: 600, top: 0, left: 0, bottom: 600, right: 800 };
    }
  }
  class Textarea extends Element {
    value = title;
  }
  const statusButton = new Element();
  statusButton.tagName = "BUTTON";
  statusButton.attributes = { "aria-label": label };
  statusButton.innerText = status;
  const titleInput = new Textarea();
  titleInput.tagName = "TEXTAREA";
  titleInput.attributes = { "aria-label": "Issue title" };
  const body = new Element();
  body.tagName = "BODY";
  body.childNodes = [titleInput, statusButton, { nodeType: 3, textContent: activity }];
  vi.stubGlobal("Element", Element);
  vi.stubGlobal("HTMLTextAreaElement", Textarea);
  vi.stubGlobal("HTMLInputElement", function StubInput() {});
  vi.stubGlobal("HTMLAnchorElement", function StubAnchor() {});
  vi.stubGlobal(
    "Node",
    Object.assign(function StubNode() {}, { TEXT_NODE: 3 }),
  );
  vi.stubGlobal("getComputedStyle", (el: Element) => ({
    display: hidden && el === statusButton ? "none" : "block",
    visibility: "visible",
    opacity: "1",
  }));
  vi.stubGlobal("innerHeight", 600);
  vi.stubGlobal("innerWidth", 800);
  vi.stubGlobal("location", { href: "https://example.invalid/tasks/issue/1" });
  vi.stubGlobal("window", {});
  vi.stubGlobal("document", {
    body,
    title: "Tasks",
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  return { Element, body };
}

it.each([
  [
    "Backlog",
    "QA review",
    "You changed status: Done",
    { status: "done" },
    true,
    false,
    8000,
    "Status",
  ],
  ["Done", "QA review", "Updated 1m ago", { status: "done" }, false, false, 8000, "Status"],
  ["In Progress", "QA review", "", { status: "in_progress" }, false, false, 8000, "Status"],
  [
    "Done",
    "Old title",
    "Renamed to New title",
    { title: "New title" },
    true,
    false,
    8000,
    "Status",
  ],
  ["Backlog", "New title: QA", "", { title: "New title: QA" }, false, false, 8000, "Status"],
  ["Backlog", "New title", "", { title: "New title", status: "done" }, true, false, 8000, "Status"],
  ["Done", "New title", "", { title: "New title", status: "done" }, false, false, 8000, "Status"],
  ["Done", "QA review", "", { status: "done" }, true, true, 8000, "Status"],
  ["Done", "QA review", "", { status: "done" }, true, false, 40, "Status"],
  ["High", "QA review", "", { priority: "high" }, false, false, 8000, "Priority"],
  ["2", "QA review", "Estimate set to 3", { estimate: "3" }, true, false, 8000, "Estimate"],
  ["3", "QA review", "", { estimate: "3" }, false, false, 8000, "Estimate"],
] as const)(
  "matches rendered write fields: %j",
  (status, title, activity, expected, pending, hidden, limit, label) => {
    pane(status, title, activity, hidden, label);
    try {
      const snapshot = workspaceAppScreen("https://example.invalid/tasks", limit, expected);
      expect(snapshot.writePending).toBe(pending);
      if (!pending) {
        expect(snapshot.screen).toContain("title" in expected ? title : status);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it.each([true, false])(
  "reads all-day events while their pane fades in (transition: %s)",
  (transition) => {
    const { Element, body } = pane("", "", "");
    class Fade {
      getKeyframes() {
        return [{ opacity: 0 }, { opacity: 1 }];
      }
    }
    const wrapper = new Element();
    Object.defineProperty(wrapper, "getAnimations", {
      value: () => (transition ? [{ playState: "running", effect: new Fade() }] : []),
    });
    const event = new Element();
    event.tagName = "BUTTON";
    event.innerText = "QA PTO fixture B";
    event.attributes = { "data-event-id": "pto", "data-day": "2026-11-19", "data-all-day": "true" };
    event.closest = (selector?: string) => (selector?.startsWith("[data-day]") ? event : null);
    wrapper.childNodes = [event];
    body.childNodes = [wrapper];
    vi.stubGlobal("KeyframeEffect", Fade);
    vi.stubGlobal("getComputedStyle", (el: unknown) => ({
      display: "block",
      visibility: "visible",
      opacity: el === wrapper ? "0" : "1",
    }));
    try {
      const result = workspaceAppScreen("https://example.invalid/calendar", 8000);
      if (transition) {
        expect(result.screen).toContain("[2026-11-19]");
        expect(result.screen).toContain("All-day: QA PTO fixture B");
        expect(result.contentKey).toContain("QA PTO fixture B");
      } else expect(result.screen).not.toContain("QA PTO fixture B");
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

it("flags an unmounted gateway/function crash document as serverError, but not in-app text mentioning crashes", () => {
  const crashText =
    "This function has crashed\n\nAn unhandled error in the function code triggered the following message:\n\nError - An unknown error has occurred\n\nConnection details\n\nNetlify internal ID: 01M7WBEWV4HE2VYEQJNDXKTSY0";
  const { body } = pane("", "", crashText);
  body.childNodes = [{ nodeType: 3, textContent: crashText }];
  try {
    expect(workspaceAppScreen("https://labs.agent-native.com/clips", 8000).serverError).toBe(true);

    vi.stubGlobal("window", { __reactRouterDataRouter: {} });
    expect(workspaceAppScreen("https://labs.agent-native.com/clips", 8000).serverError).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});
