import { expect, it, vi } from "vite-plus/test";
import { workspaceAppScreen } from "./workspaceAppScreen";

function pane(status: string, title: string, activity: string, hidden = false, label = "Status") {
  class Element {
    tagName = "DIV";
    innerText = "";
    childNodes: unknown[] = [];
    attributes: Record<string, string> = {};
    closest() {
      return null;
    }
    matches() {
      return false;
    }
    querySelectorAll() {
      return [];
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
