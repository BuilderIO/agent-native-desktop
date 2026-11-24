import { describe, expect, it } from "@effect/vitest";

import { hostedWorkspaceChecks, layoutChecks, type Snapshot, type SnapshotNode } from "./checks.ts";

const APP = "com.t3tools.t3code.dev";
const node = (index: number, fields: Omit<SnapshotNode, "index">): SnapshotNode => ({
  index,
  hittable: true,
  kind: "button",
  ...fields,
});

const failing = (snapshot: Snapshot) =>
  Object.fromEntries(
    layoutChecks(snapshot, APP)
      .filter((item) => !item.pass)
      .map((item) => [item.name, item.detail]),
  );

const page = {
  width: 466,
  height: 560,
  textLength: 400,
  controls: 10,
  loadError: false,
  login: false,
  overlaps: [],
};
const names = (checks: ReturnType<typeof hostedWorkspaceChecks>) =>
  checks.filter((item) => !item.pass).map((item) => item.name);

// Closed display: the app from the top safe area to a compact bar of its controls and the prompt.
const phoneApp: Snapshot = {
  viewport: { width: 466, height: 678 },
  nodes: [
    ...["Back to apps", "Reload", "Chat"].map((label, index) =>
      node(index, {
        type: "Button",
        label,
        rect: { x: 20 + 40 * index, y: 610, width: 40, height: 40 },
      }),
    ),
    node(3, { label: "Ask anything", rect: { x: 152, y: 608, width: 298, height: 44 } }),
    node(4, { type: "WebView", rect: { x: 0, y: 0, width: 466, height: 600 } }),
  ],
};
// Apps grid: tabs on the left of the prompt in one bottom row.
const grid: Snapshot = {
  viewport: { width: 466, height: 678 },
  nodes: [
    ...["Chats", "Apps", "Settings"].map((label, index) =>
      node(index, {
        type: "Button",
        label,
        rect: { x: 16 + 50 * index, y: 596, width: 48, height: 60 },
      }),
    ),
    node(3, { label: "Ask anything", rect: { x: 188, y: 604, width: 200, height: 44 } }),
    node(4, { type: "Button", label: "Open Mail" }),
    node(5, { type: "Button", label: "Open Calendar" }),
    node(6, { type: "Button", label: "Open Content" }),
  ],
};
// Open landscape: the rail on top of the chat column, the prompt under it, the app full height.
const split: Snapshot = {
  viewport: { width: 951, height: 669 },
  nodes: [
    ...["Chats", "Apps", "Settings"].map((label, index) =>
      node(index, {
        type: "Button",
        label,
        rect: { x: 70 + 40 * index, y: 10, width: 40, height: 40 },
      }),
    ),
    node(3, { label: "Ask anything", rect: { x: 16, y: 600, width: 350, height: 44 } }),
    node(4, { type: "WebView", rect: { x: 392, y: 0, width: 475, height: 650 } }),
  ],
};

it("accepts the headerless layouts and rejects load failures, blank apps and displaced chrome", () => {
  expect(names(hostedWorkspaceChecks(phoneApp, { kind: "app", page }))).toEqual([]);
  expect(names(hostedWorkspaceChecks(grid, { kind: "grid" }))).toEqual([]);
  expect(names(hostedWorkspaceChecks(split, { kind: "app", page }))).toEqual([]);
  const dock = {
    ...phoneApp,
    nodes: [
      node(0, {
        type: "Button",
        label: "New chat",
        rect: { x: 16, y: 608, width: 48, height: 44 },
      }),
      node(1, {
        type: "Button",
        label: "Show pinned apps",
        rect: { x: 360, y: 608, width: 44, height: 44 },
      }),
      node(3, { label: "Ask anything", rect: { x: 80, y: 608, width: 270, height: 44 } }),
      node(4, { type: "WebView", rect: { x: 0, y: 0, width: 466, height: 600 } }),
    ],
  };
  expect(names(hostedWorkspaceChecks(dock, { kind: "app", page }))).toEqual([]);
  const expandedDock = {
    ...dock,
    nodes: [
      node(99, {
        type: "Other",
        label: "Expand prompt bar",
        rect: { x: 0, y: 0, width: 466, height: 678 },
      }),
      ...dock.nodes.map((item) => {
        if (item.label === "Show pinned apps") return { ...item, label: "Collapse all apps" };
        if (item.label === "Ask anything")
          return { ...item, type: "Button", label: "Expand prompt bar" };
        return item;
      }),
    ],
  };
  expect(names(hostedWorkspaceChecks(expandedDock, { kind: "app", page }))).toEqual([]);
  expect(
    names(
      hostedWorkspaceChecks(
        { ...dock, nodes: dock.nodes.filter((node) => node.label !== "New chat") },
        { kind: "app", page },
      ),
    ),
  ).toContain("dock navigation available");
  expect(
    names(
      hostedWorkspaceChecks(
        {
          ...dock,
          nodes: dock.nodes.map((node) =>
            node.label === "Show pinned apps"
              ? { ...node, rect: { x: 180, y: 608, width: 44, height: 44 } }
              : node,
          ),
        },
        { kind: "app", page },
      ),
    ),
  ).toContain("prompt beside app dock");
  expect(
    names(
      hostedWorkspaceChecks(
        {
          ...dock,
          nodes: dock.nodes.map((node) =>
            node.type === "WebView"
              ? { ...node, rect: { x: 0, y: 0, width: 466, height: 660 } }
              : node,
          ),
        },
        { kind: "app", page },
      ),
    ),
  ).toContain("app clear of shell controls");
  expect(names(hostedWorkspaceChecks(split, { kind: "chat" }))).toEqual(["Chats screen opened"]);

  expect(
    names(hostedWorkspaceChecks(phoneApp, { kind: "app", page: { ...page, loadError: true } })),
  ).toContain("no hosted app load error");
  expect(
    hostedWorkspaceChecks(phoneApp, {
      kind: "app",
      page: { ...page, inlineDocumentsWork: false },
    }).find((item) => item.name === "inline message documents render")?.pass,
  ).toBe(false);
  expect(
    names(
      hostedWorkspaceChecks(phoneApp, {
        kind: "app",
        page: { ...page, width: 0, height: 0, textLength: 0 },
      }),
    ),
  ).toContain("nonblank hosted app");
  expect(names(hostedWorkspaceChecks(phoneApp, { kind: "grid" }))).toContain(
    "hosted page hidden outside Chats",
  );
  expect(names(hostedWorkspaceChecks(phoneApp, { kind: "grid" }))).toContain("Apps grid opened");
  expect(
    hostedWorkspaceChecks(grid, { kind: "settings" }).find(
      (item) => item.name === "Settings list opened",
    )?.pass,
  ).toBe(false);

  // A shell header over the content fails everywhere but Settings, which names the build.
  const brand = node(9, {
    type: "Other",
    label: "Agent-Native, workspace",
    rect: { x: 16, y: 0, width: 220, height: 44 },
  });
  const withHeader = (screen: Snapshot) => ({ ...screen, nodes: [...screen.nodes, brand] });
  expect(names(hostedWorkspaceChecks(withHeader(grid), { kind: "grid" }))).toContain(
    "no shell header",
  );
  expect(names(hostedWorkspaceChecks(withHeader(grid), { kind: "settings" }))).not.toContain(
    "no shell header",
  );

  // The tab bar stacked under the app's own bottom nav is the old double bar.
  const doubleBar = { ...phoneApp, nodes: [...phoneApp.nodes, ...grid.nodes.slice(0, 3)] };
  expect(names(hostedWorkspaceChecks(doubleBar, { kind: "app", page }))).toContain(
    "one compact bottom bar under the app",
  );
  // An app pushed down under a header row.
  const lowered = {
    ...phoneApp,
    nodes: phoneApp.nodes.map((item) =>
      item.index === 4 ? { ...item, rect: { x: 0, y: 95, width: 466, height: 505 } } : item,
    ),
  };
  expect(names(hostedWorkspaceChecks(lowered, { kind: "app", page }))).toContain(
    "app starts at the top safe area",
  );
  // A tall status bar: an app starting right under it is at the top safe area.
  expect(names(hostedWorkspaceChecks(lowered, { kind: "app", page, safeTop: 92 }))).not.toContain(
    "app starts at the top safe area",
  );
  expect(names(hostedWorkspaceChecks(lowered, { kind: "app", page, safeTop: 40 }))).toContain(
    "app starts at the top safe area",
  );
  const covered = {
    ...phoneApp,
    nodes: phoneApp.nodes.map((item) =>
      item.index === 4 ? { ...item, rect: { x: 0, y: 0, width: 466, height: 660 } } : item,
    ),
  };
  expect(names(hostedWorkspaceChecks(covered, { kind: "app", page }))).toContain(
    "app clear of shell controls",
  );
  const nativeSearch = {
    ...grid,
    nodes: [
      ...grid.nodes,
      node(7, {
        type: "SearchField",
        label: "Search settings",
        rect: { x: 114, y: 604, width: 240, height: 28 },
      }),
    ],
  };
  expect(names(hostedWorkspaceChecks(nativeSearch, { kind: "grid" }))).toContain(
    "native fields clear of shell controls",
  );
  const stacked = {
    ...grid,
    nodes: grid.nodes.map((item) =>
      item.index === 3 ? { ...item, rect: { ...item.rect!, x: 16, y: 540 } } : item,
    ),
  };
  expect(names(hostedWorkspaceChecks(stacked, { kind: "grid" }))).toContain("prompt beside tabs");

  // Landscape: an app stopping above a full-width bar, or a prompt reaching under the app.
  const shortApp = {
    ...split,
    nodes: split.nodes.map((item) =>
      item.index === 4 ? { ...item, rect: { x: 392, y: 60, width: 475, height: 520 } } : item,
    ),
  };
  expect(names(hostedWorkspaceChecks(shortApp, { kind: "app", page }))).toContain(
    "full-height app beside chat",
  );
  const widePrompt = {
    ...split,
    nodes: split.nodes.map((item) =>
      item.index === 3 ? { ...item, rect: { x: 200, y: 600, width: 700, height: 44 } } : item,
    ),
  };
  expect(names(hostedWorkspaceChecks(widePrompt, { kind: "app", page }))).toContain(
    "chat bar only in chat column",
  );
  expect(
    hostedWorkspaceChecks(phoneApp, { kind: "app", page, backgroundPagesHidden: false }).find(
      (item) => item.name === "inactive apps pause foreground reads",
    )?.pass,
  ).toBe(false);
});

describe("layoutChecks", () => {
  it("flags broken chrome but not scrolled content, nested controls or duplicates", () => {
    const snapshot: Snapshot = {
      appBundleId: APP,
      viewport: { width: 400, height: 800 },
      nodes: [
        node(0, {
          kind: "application",
          hittable: false,
          rect: { x: 0, y: 0, width: 400, height: 800 },
        }),
        node(1, {
          kind: "scroll-area",
          parentIndex: 0,
          rect: { x: 0, y: 0, width: 400, height: 700 },
        }),
        node(2, {
          label: "Row past the edge",
          parentIndex: 1,
          rect: { x: 0, y: 680, width: 400, height: 60 },
        }),
        node(3, { label: "Send", parentIndex: 0, rect: { x: 340, y: 770, width: 80, height: 40 } }),
        node(4, {
          label: "Card",
          parentIndex: 0,
          rect: { x: 10, y: 100, width: 200, height: 100 },
        }),
        node(5, { label: "Inner", parentIndex: 4, rect: { x: 20, y: 110, width: 50, height: 40 } }),
        node(6, { label: "Twin", parentIndex: 0, rect: { x: 10, y: 300, width: 80, height: 40 } }),
        node(7, { label: "Twin", parentIndex: 0, rect: { x: 10, y: 300, width: 80, height: 40 } }),
        node(8, {
          label: "Plan",
          parentIndex: 0,
          rect: { x: 100, y: 400, width: 100, height: 40 },
        }),
        node(9, {
          label: "Stop",
          parentIndex: 0,
          rect: { x: 120, y: 405, width: 100, height: 40 },
        }),
        node(10, {
          kind: "text-field",
          label: "Message",
          parentIndex: 0,
          rect: { x: 0, y: 600, width: 300, height: 40 },
        }),
        node(12, {
          label: "Row of a covered screen",
          parentIndex: 1,
          rect: { x: 100, y: 400, width: 100, height: 40 },
        }),
        node(11, {
          kind: "keyboard",
          hittable: false,
          rect: { x: 0, y: 500, width: 400, height: 300 },
        }),
      ],
    };

    expect(failing(snapshot)).toEqual({
      "no control cut off by the screen edge": '"Send" at 340,770 80×40',
      "no controls stacked on each other": '"Plan" and "Stop"',
      "no input under the keyboard": '"Message" at 0,600 300×40',
    });
  });

  it("flags an error screen and controls under Android system bars", () => {
    const snapshot: Snapshot = {
      appBundleId: APP,
      viewport: { width: 1080, height: 2400 },
      nodes: [
        node(0, {
          kind: "text",
          label: "Render Error",
          rect: { x: 0, y: 200, width: 600, height: 60 },
        }),
        node(1, {
          kind: "text",
          systemBar: "status",
          bundleId: "com.android.systemui",
          rect: { x: 0, y: 0, width: 1080, height: 60 },
        }),
        node(2, {
          label: "Search",
          bundleId: APP,
          rect: { x: 900, y: 10, width: 120, height: 80 },
        }),
      ],
    };

    expect(Object.keys(failing(snapshot))).toEqual([
      "no error screen",
      "no control under a system bar",
    ]);
  });
});
