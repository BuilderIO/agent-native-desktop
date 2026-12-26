import type { NeedsYouRow } from "@t3tools/client-runtime/state/needs-you";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

type Children = { children?: ReactNode };

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  View: ({ children }: Children) => <div>{children}</div>,
  useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1, scale: 3 }),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ProjectFavicon", () => ({ ProjectFavicon: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: Children) => <span>{children}</span>,
}));
vi.mock("../../components/ui/RowPressable", () => ({
  RowPressable: ({
    children,
    onPress,
    accessibilityLabel,
  }: Children & { onPress?: () => void; accessibilityLabel?: string }) => (
    <button type="button" aria-label={accessibilityLabel} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("../settings/appearance/useScaledTextRole", () => ({
  useScaledTextRole: () => ({ fontSize: 17, lineHeight: 22 }),
}));
vi.mock("./thread-list-row-appearance", () => ({
  THREAD_LIST_ROW_CONTENT_CLASS_NAME: "",
  THREAD_LIST_ROW_DIVIDERS: false,
  THREAD_LIST_SIDEBAR_ROW_STYLE: {},
  selectedThreadRowColors: {},
}));
vi.mock("./thread-list-items", () => ({
  STATUS_LABEL_BY_STATUS: {
    approval: { icon: "exclamationmark.shield", iconTintClassName: "" },
    input: { icon: "questionmark.bubble", iconTintClassName: "" },
  },
  ThreadListSection: ({ label }: { label: string }) => <h2>{label}</h2>,
}));

import { NeedsYouSection } from "./NeedsYouSection";

const desk = EnvironmentId.make("desk");
const row = (
  id: string,
  kind: NeedsYouRow["kind"],
  summary: string | null,
  count = 1,
): NeedsYouRow => ({
  key: `${id}:${kind}`,
  thread: { environmentId: desk, threadId: ThreadId.make(id) },
  projectId: ProjectId.make("project"),
  title: `Chat ${id}`,
  kind,
  summary,
  count,
  since: "2026-12-14T09:00:00.000Z",
});

function render(rows: ReadonlyArray<NeedsYouRow>) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const opened: ScopedThreadRef[] = [];
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() =>
    root.render(
      <NeedsYouSection
        rows={rows}
        selectedThreadKey={null}
        projectByKey={new Map()}
        environmentLabelsById={new Map()}
        onOpenThread={(thread) => opened.push(thread)}
      />,
    ),
  );
  return { container, opened, unmount: () => act(() => root.unmount()) };
}

it("renders nothing while no chat is waiting", () => {
  const view = render([]);
  expect(view.container.innerHTML).toBe("");
  view.unmount();
});

it("opens exactly the chat a row names, and only opens it", () => {
  const view = render([
    row("a", "approval", "Run the migration"),
    row("b", "question", "Which branch?", 2),
  ]);
  expect(view.container.querySelector("h2")?.textContent).toBe("Needs you");
  const buttons = [...view.container.querySelectorAll("button")];
  // One control per row: nothing here approves, answers or dismisses a request.
  expect(buttons).toHaveLength(2);
  expect(buttons.map((button) => button.textContent)).toEqual([
    expect.stringContaining("Review"),
    expect.stringContaining("Answer"),
  ]);
  expect(view.container.textContent).toContain("Run the migration");
  expect(view.container.textContent).toContain("2 requests waiting");

  act(() => buttons[1]!.click());
  expect(view.opened).toEqual([{ environmentId: desk, threadId: "b" }]);
  view.unmount();
});

it("says what a chat that has not loaded yet is waiting for", () => {
  const view = render([row("a", "approval", null), row("b", "question", null)]);
  expect(view.container.textContent).toContain("Waiting for your approval");
  expect(view.container.textContent).toContain("Waiting for your answer");
  view.unmount();
});
