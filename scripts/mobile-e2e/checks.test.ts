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

it("rejects load failures, blank apps, retained overlays and displaced chrome", () => {
  const snapshot: Snapshot = {
    viewport: { width: 466, height: 678 },
    nodes: [
      node(0, {
        type: "Other",
        label: "Agent-Native, workspace",
        rect: { x: 16, y: 0, width: 220, height: 44 },
      }),
      ...["Chats", "Apps", "Settings"].map((label, index) =>
        node(index + 1, {
          type: "Button",
          label,
          rect: { x: 16 + 50 * index, y: 596, width: 48, height: 60 },
        }),
      ),
      node(4, { label: "Ask anything", rect: { x: 188, y: 604, width: 200, height: 44 } }),
      node(5, { type: "WebView", rect: { x: 0, y: 88, width: 466, height: 490 } }),
    ],
  };
  const page = {
    width: 466,
    height: 490,
    textLength: 400,
    controls: 10,
    loadError: false,
    login: false,
    overlaps: [],
  };
  const failures = (screen = snapshot, sample = page, kind: "app" | "grid" = "app") =>
    hostedWorkspaceChecks(screen, { kind, page: sample })
      .filter((item) => !item.pass)
      .map((item) => item.name);
  expect(failures()).toEqual([]);
  expect(failures(snapshot, { ...page, loadError: true })).toContain("no hosted app load error");
  expect(
    hostedWorkspaceChecks(snapshot, {
      kind: "app",
      page: { ...page, inlineDocumentsWork: false },
    }).find((item) => item.name === "inline message documents render")?.pass,
  ).toBe(false);
  expect(failures(snapshot, { ...page, width: 0, height: 0, textLength: 0 })).toContain(
    "nonblank hosted app",
  );
  expect(failures(snapshot, page, "grid")).toContain("hosted page hidden outside Chats");
  expect(failures(snapshot, page, "grid")).toContain("Apps grid opened");
  expect(
    hostedWorkspaceChecks(snapshot, { kind: "settings" }).find(
      (item) => item.name === "Settings list opened",
    )?.pass,
  ).toBe(false);
  const nativeSearch = {
    ...snapshot,
    nodes: [
      ...snapshot.nodes,
      node(6, {
        type: "SearchField",
        label: "Search settings",
        rect: { x: 114, y: 604, width: 240, height: 28 },
      }),
    ],
  };
  expect(failures(nativeSearch)).toContain("native fields clear of shell controls");
  const covered = {
    ...snapshot,
    nodes: snapshot.nodes.map((item) =>
      item.index === 5 ? { ...item, rect: { x: 0, y: 20, width: 466, height: 630 } } : item,
    ),
  };
  expect(failures(covered)).toContain("app clear of shell controls");
  expect(failures(covered)).toContain("persistent shell header");
  const stacked = {
    ...snapshot,
    nodes: snapshot.nodes.map((item) =>
      item.index === 4 ? { ...item, rect: { ...item.rect!, x: 16, y: 540 } } : item,
    ),
  };
  expect(failures(stacked)).toContain("prompt beside tabs");
  expect(
    hostedWorkspaceChecks(snapshot, { kind: "app", page, backgroundPagesHidden: false }).find(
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
