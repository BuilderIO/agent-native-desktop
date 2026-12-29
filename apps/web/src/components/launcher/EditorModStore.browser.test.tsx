import { updateAgent } from "../../../test/modUpdateAgent";
import "../../../test/storeAgent";
import { sha256 } from "@noble/hashes/sha2";
import { hasAdvancedAction } from "./customModAdvanced";
import { bytesToHex } from "@noble/hashes/utils";
import { sourcePackages } from "@agent-native/shell/sourcePackages";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { T3Editor } from "./T3Editor";
import { act, render } from "../../../test/render";
import "~/index.css";
import { modJobStore } from "./modJobs";
import { runBackgroundAction } from "./backgroundAction";
import { EditorModStore } from "./EditorModStore";
import { EditorSourceMod } from "./EditorSourceMod";
import { acquire, closeEditor, editors, liveTab } from "./library";
import { ReviewedCard } from "./AppDetailMods";
import { SidebarModCard, sidebarListing } from "./SidebarModCard";
import { T3ModCard } from "./T3ModCard";
import type { SourceMod } from "./sourceClient";
import type { ReviewedMod, ReviewedMods } from "./useReviewedMods";
const source = vi.hoisted(() => {
  // A previous browser fixture may have intentionally interrupted an install.
  localStorage.removeItem("agent-native.modJobs.v1");
  return vi.fn();
});
// These fixtures exercise the queue on a ready app. AppGet covers acquisition.
vi.mock("./library", async (original) => ({
  ...(await original<typeof import("./library")>()),
  acquireForMod: async () => true,
}));
vi.mock("./sourceClient", () => ({
  hasSource: true,
  hasT3: true,
  hasT3Shortcut: true,
  subscribeToT3Window: vi.fn(),
  subscribeToT3Update: vi.fn(),
  source,
}));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));
vi.mock("./modJobGateway", () => ({
  resumeModJobs: vi.fn(),
  modJobGateway: { createThread: async () => null },
}));

function Drawer({ id, onEditionChange = vi.fn() }: { id: string; onEditionChange?: () => void }) {
  const app = editors.find((entry) => entry.id === id)!;
  const version = app.web?.version ?? "1";
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="relative flex h-screen justify-end bg-background text-foreground [--launcher-pane:clamp(300px,25vw,360px)]">
        <EditorSourceMod
          appId={app.id}
          name={app.name}
          version={version}
          visible
          onEditionChange={onEditionChange}
        />
        <EditorModStore
          tab={{ app, version, url: window.location.protocol + "//" + id + ".artcraft.invalid/" }}
        />
      </div>
    </GTProvider>
  );
}
it("puts only this app’s blocked mods above search and removes the matching edition", async () => {
  const sha = "a".repeat(64);
  const blocked = { app: "excalidraw", title: "Bold lines", sha, latest: true };
  let removed = false;
  source.mockReset().mockImplementation(async ({ action }) => {
    if (action === "editorRollback") removed = true;
    return action === "modRevoked"
      ? { revoked: removed ? [] : [blocked, { ...blocked, app: "t3", title: "Quiet inbox" }] }
      : { reviewedStatus: { items: [], busy: false, canRetry: false } };
  });
  await using screen = await render(<Drawer id="excalidraw" />);
  const alert = screen.getByText(/Bold lines was blocked/);
  await expect.element(alert).toBeVisible();
  expect(alert.element().closest("header")).toBeTruthy();
  await expect.element(screen.getByText(/Quiet inbox/)).not.toBeInTheDocument();
  await button("Remove mod").click();
  await expect.element(alert).not.toBeInTheDocument();
  expect(source).toHaveBeenCalledWith({
    action: "editorRollback",
    id: "excalidraw",
    reviewedDigest: sha,
  });
});

it("puts blocked mods before setup without reviewed choices and offers the next removal", async () => {
  const app = editors.find((entry) => entry.id === "excalidraw")!;
  const older = { app: app.id, title: "Wide lines", sha: "b".repeat(64), latest: false };
  const newer = { ...older, title: "Red lines", sha: "c".repeat(64), latest: true };
  let revoked = [older, newer];
  source.mockReset().mockImplementation(async ({ action, reviewedDigest }) => {
    if (action === "modRevoked") return { revoked };
    if (action === "editorRollback")
      revoked = revoked
        .filter((item) => item.sha !== reviewedDigest)
        .map((item) => ({ ...item, latest: true }));
    return { reviewedStatus: { items: [], busy: false, canRetry: false } };
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <EditorModStore
        fullPane
        onGoToApp={vi.fn()}
        tab={{ app, version: "1", url: "about:blank" }}
      />
    </GTProvider>,
  );
  const first = screen.getByText(/Wide lines was blocked/);
  await expect.element(first).toBeVisible();
  expect(first.element().closest("[data-store-steps]")?.firstElementChild).toBe(
    button("Remove mod").element().closest('[role="alert"]'),
  );
  await button("Remove mod").click();
  await expect.element(screen.getByText(/Red lines was blocked/)).not.toBeInTheDocument();
  await button("Remove mod").click();
  await expect.element(first).not.toBeInTheDocument();
  expect(source).toHaveBeenCalledWith({
    action: "editorRollback",
    id: app.id,
    reviewedDigest: older.sha,
  });
});

const lent = (appId: string, action: "latest" | "review" | "restore") =>
  vi.waitFor(() => expect(hasAdvancedAction(appId, action)).toBe(true));
const button = (name: string) => page.getByRole("button", { name, exact: true });
function patch(id: string): ReviewedMod {
  return {
    appId: id,
    id: id + ":" + editorSourceById(id)!.reviewedPatchSha256,
    name: "Sample",
    description: "Example",
    phase: "idle",
    installed: false,
    canUndo: false,
  };
}
function choices(appId: string, count: number): ReviewedMod[] {
  return Array.from({ length: count }, (_, index) => ({
    ...patch(appId),
    id: appId + ":" + (index + 50).toString(16).padStart(64, "0"),
    name: `Choice ${index + 1}`,
  }));
}

it("pairs picture tiles above plain rows in an open app's Mods panel", async () => {
  await page.viewport(1280, 900);
  const app = editors.find((entry) => entry.id === "photocraft")!;
  const picture = (pkg: { patchId: string; manifest: { title: string } }) => ({
    ...patch(app.id),
    id: app.id + ":" + pkg.patchId,
    name: pkg.manifest.title,
  });
  const items = [
    picture(sourcePackages["photocraft-history"]),
    { ...choices(app.id, 1)[0]!, name: "Smooth brush" },
    picture(sourcePackages["photocraft-layer-names"]),
  ];
  source.mockReset().mockImplementation(async () => ({
    reviewedStatus: { items: items.map((item) => ({ ...item })), busy: false, canRetry: false },
  }));
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="@container/native">
        <EditorModStore fullPane tab={{ app, version: "1", url: "about:blank" }} />
      </div>
    </GTProvider>,
  );
  const row = screen.getByText("Smooth brush", { exact: true });
  await expect.element(row).toBeVisible();
  const tiles = screen.container.querySelectorAll("article[data-mod-card]");
  expect(tiles).toHaveLength(2);
  const images = [...tiles].map((tile) => tile.querySelector("img")!);
  await Promise.all(images.map((image) => image.decode()));
  expect(new Set(images.map((image) => image.naturalWidth / image.naturalHeight)).size).toBe(2);
  const titleTop = (name: string) =>
    screen.getByText(name, { exact: true }).element().getBoundingClientRect().top;
  expect(titleTop("History wipe")).toBe(titleTop("Find and replace layer names"));
  const first = tiles[0]!.getBoundingClientRect();
  expect(tiles[1]!.getBoundingClientRect().top).toBe(first.top);
  expect(row.element().getBoundingClientRect().top).toBeGreaterThan(first.bottom);
  Object.assign(items[0]!, { installed: true, phase: "installed", canUndo: true });
  await act(() => {
    window.dispatchEvent(new Event("launcher-mods-changed"));
  });
  await expect.element(button("Manage History wipe")).toBeVisible();
  expect(screen.container.querySelector("article[data-mod-card]")).toBe(tiles[0]);
});

it.each(["editor", "install"])(
  "offers search at eight mods and clears a hidden filter in the %s pane",
  async (pane) => {
    const app = editors.find((entry) => entry.id === "excalidraw")!;
    let count = 0;
    source.mockReset().mockImplementation(async () => ({
      reviewedStatus: {
        items: [...choices(app.id, count), patch("photocraft")],
        busy: false,
        canRetry: false,
      },
    }));
    const refresh = (size: number) =>
      act(() => {
        count = size;
        window.dispatchEvent(new Event("launcher-mods-changed"));
      });
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        {pane === "editor" ? (
          <EditorModStore tab={{ app, version: "1", url: "about:blank" }} />
        ) : (
          <EditorModStore preparing={app} />
        )}
      </GTProvider>,
    );
    const input = screen.getByRole("searchbox", { name: "Search mods" });
    expect(screen.getByText("No mods yet.").query()).toBeNull();
    expect(input.query()).toBeNull();
    await refresh(7);
    await expect.element(button("Choice 7")).toBeVisible();
    expect(input.query()).toBeNull();
    await refresh(8);
    await input.fill("missing");
    await expect.element(screen.getByText("No results found.")).toBeVisible();
    await expect.element(input).toHaveValue("missing");
    await refresh(7);
    await expect.element(button("Choice 7")).toBeVisible();
    expect(input.query()).toBeNull();
    await refresh(8);
    await expect.element(input).toHaveValue("");
    await expect.element(button("Choice 8")).toBeVisible();
  },
);

it("keeps a prepared workspace separate while searching, installing and undoing a reviewed mod", async () => {
  const item = patch("figcraft");
  source.mockReset().mockImplementation(async ({ action }) => {
    if (action === "editorStatus") return { prepared: true, hasReviewedPatch: true };
    if (action === "reviewedInstall")
      Object.assign(item, { phase: "installed", installed: true, canUndo: true });
    if (action === "reviewedUndo") Object.assign(item, patch("figcraft"));
    return {
      reviewedStatus: {
        items: [{ ...item }, ...choices("figcraft", 7), patch("photocraft")],
        busy: false,
        canRetry: false,
      },
    };
  });
  await using screen = await render(<Drawer id="figcraft" />);
  await expect.element(button("Get Classic UI")).toBeVisible();
  for (const label of [
    "Load patch for review",
    "Team mods",
    "Import mod file",
    "Build preview",
    "Discard",
    "Get History wipe",
  ])
    expect(button(label).query()).toBeNull();
  const input = screen.getByRole("searchbox");
  await input.fill("no such mod");
  await expect.element(screen.getByText("No results found.")).toBeVisible();
  await input.fill("Tag your local agents");
  await expect.element(screen.getByText("Agent mentions for FigCraft")).toBeVisible();
  expect(screen.getByText("Comment tool").query()).toBeNull();
  await input.fill("top bar");
  await button("Classic UI").click();
  await expect
    .element(screen.getByRole("button", { name: /^Enlarge Classic UI/ }).first())
    .toBeVisible();
  await button("Get Classic UI").click();
  await vi.waitFor(() =>
    expect(source).toHaveBeenCalledWith({
      action: "reviewedInstall",
      authorized: true,
      ids: [item.id],
    }),
  );
  await button("Back to mods").click();
  await expect.element(input).toHaveValue("top bar");
  const row = screen.getByRole("article", { name: "Classic UI" });
  await expect.element(row.getByRole("button", { name: "Manage Classic UI" })).toBeVisible();
  expect(row.element().querySelector("img:not([width])")).toBeNull();
  expect(button("Roll back").query()).toBeNull();
  await button("Classic UI").click();
  await button("Roll back").click();
  await button("Back to mods").click();
  expect(source).toHaveBeenCalledWith({ action: "reviewedUndo", ids: ["figcraft"] });
  await expect.element(button("Get Classic UI")).toBeVisible();
  await button("Custom mods").click();
  await lent("figcraft", "review");
  expect(
    source.mock.calls
      .map(([request]) => request.action)
      .filter(
        (action) =>
          ![
            "modRevoked",
            "editorStatus",
            "reviewedList",
            "reviewedInstall",
            "reviewedUndo",
          ].includes(action),
      ),
  ).toEqual([]);
});

it("queues another T3 Get while the first is building and retries only the failed item", async () => {
  const items = ["Clean tabs", "Short titles"].map((name, index): ReviewedMod => ({
    id: "t3:" + String(index).repeat(64),
    appId: "t3",
    name,
    description: "Keep the current chat visible.",
    installed: false,
    canUndo: false,
    phase: "idle",
  }));
  const first = items[0]!;
  const second = items[1]!;
  const accepted = Promise.withResolvers<void>();
  source.mockReset().mockImplementation(async ({ action, ids }) => {
    if (action === "reviewedInstall") {
      if (ids[0] === first.id) {
        await accepted.promise;
        first.phase = "building";
      } else if (second.phase !== "failed") {
        Object.assign(second, { phase: "failed", error: "Free space and retry." });
      } else
        Object.assign(second, {
          phase: "installed",
          installed: true,
          canUndo: true,
          error: undefined,
        });
    }
    return {
      reviewedStatus: {
        items: structuredClone(items),
        busy: first.phase === "building",
        canRetry: second.phase === "failed",
      },
    };
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <T3Editor visible drawer />
    </GTProvider>,
  );
  await button("Clean tabs").click();
  expect(button("Build preview").query()).toBeNull();
  await button("Get Clean tabs").click();
  const detail = screen.getByRole("article", { name: "Clean tabs" });
  await expect
    .element(detail.getByRole("progressbar", { name: "Preparing… Clean tabs" }))
    .toBeVisible();
  const spinner = detail.element().querySelector('[role="status"] svg');
  expect(spinner?.getAttribute("class")).toContain("animate-spin");
  expect(button("Cancel Clean tabs").query()).toBeNull();
  expect(button("Get Clean tabs").query()).toBeNull();
  accepted.resolve();
  await expect
    .element(detail.getByRole("progressbar", { name: "Installing… Clean tabs" }))
    .toBeVisible();
  await button("Back to mods").click();
  await expect.element(button("Cancel Clean tabs")).toBeVisible();
  await button("Get Short titles").click();
  await expect
    .element(screen.getByRole("progressbar", { name: "Queued Short titles" }))
    .toBeVisible();
  for (const label of ["Show mods", "Hide mods"]) {
    const toggle = button(label);
    await toggle.hover();
    expect(getComputedStyle(toggle.element()).cursor).toBe("pointer");
    expect(getComputedStyle(toggle.element()).textDecorationLine).toBe("none");
    if (label === "Show mods") await toggle.click();
  }
  const queued = screen
    .getByRole("list", { name: "Mods in this batch" })
    .getByRole("button", { name: "Short titles" });
  const batch = screen.getByRole("list", { name: "Mods in this batch" });
  await expect.element(batch.getByRole("button", { name: "Cancel Short titles" })).toBeVisible();
  await expect
    .element(batch.getByRole("button", { name: "Manage Short titles" }))
    .not.toBeInTheDocument();
  const title = queued.getByText("Short titles");
  await title.hover();
  expect(getComputedStyle(queued.element()).cursor).toBe("pointer");
  expect(getComputedStyle(title.element()).textDecorationLine).toBe("none");
  await queued.click();
  await expect.element(button("Back to mods")).toHaveFocus();
  await expect
    .element(
      screen
        .getByRole("article", { name: "Short titles" })
        .getByRole("button", { name: "Cancel Short titles" }),
    )
    .toBeVisible();
  await button("Back to mods").click();
  await expect.element(queued).toHaveFocus();
  await button("Hide mods").click();
  expect(source.mock.calls.filter(([request]) => request.action === "reviewedInstall")).toEqual([
    [{ action: "reviewedInstall", authorized: true, ids: [first.id] }],
  ]);
  Object.assign(first, { phase: "installed", installed: true, canUndo: true });
  await act(() => {
    window.dispatchEvent(new Event("launcher-mods-changed"));
  });
  await expect.element(screen.getByText("Free space and retry.")).toBeVisible();
  await button("Get Short titles").click();
  await vi.waitFor(() =>
    expect(
      source.mock.calls
        .filter(([request]) => request.action === "reviewedInstall")
        .map(([request]) => request.ids),
    ).toEqual([[first.id], [second.id], [second.id]]),
  );
  expect(screen.getByRole("searchbox").query()).toBeNull();
  await expect.element(button("Short titles")).toBeVisible();
  await expect.element(button("Undo last change")).not.toBeInTheDocument();
  await button("Short titles").click();
  await expect.element(button("Remove Short titles")).toBeEnabled();
  expect(button("Roll back").query()).toBeNull();
  expect(button("Undo last change").query()).toBeNull();
  expect(
    source.mock.calls.some(([request]) =>
      ["apply", "prepare", "preview", "teamList"].includes(request.action),
    ),
  ).toBe(false);
});

it.each(["sidebar", "details", "featured", "listing"])(
  "keeps Picker progress, reopen and update distinct on the %s surface",
  async (surface) => {
    const mod: SourceMod = {
      version: 1,
      app: "t3",
      name: "Browser Element Picker",
      instructions: "Pick an element.",
      base: "0".repeat(40),
      patch: "sample",
    };
    const id = "t3:" + bytesToHex(sha256(new TextEncoder().encode(mod.base + mod.patch)));
    const update = vi.fn();
    const select = vi.fn();
    const view = (changes: Partial<ReviewedMod>) => {
      const item: ReviewedMod = {
        id,
        name: mod.name,
        appId: mod.app,
        description: mod.instructions,
        phase: "installed",
        installed: true,
        canUndo: true,
        updateAvailable: true,
        ...changes,
      };
      const mods: ReviewedMods = {
        items: [item],
        busy: false,
        canRetry: true,
        install: vi.fn(),
        update,
        retry: vi.fn(),
        remove: vi.fn(),
        undo: vi.fn(),
        refresh: vi.fn(),
        cancel: vi.fn(),
      };
      return (
        <GTProvider translations={{ en: {} }} locale="en">
          {surface === "sidebar" ? (
            <SidebarModCard listing={sidebarListing(item)} mods={mods} onSelect={select} />
          ) : surface === "details" ? (
            <ReviewedCard item={item} mods={mods} />
          ) : (
            <T3ModCard
              mod={mod}
              kind="browser-element-picker"
              reviewed={mods}
              installed
              featured={surface === "featured"}
              onSelect={select}
            />
          )}
        </GTProvider>
      );
    };
    await using screen = await render(view({}));
    const updateButton = button("Update Browser Element Picker");
    await updateButton.click();
    expect(update).toHaveBeenCalledExactlyOnceWith(id);
    expect(select).not.toHaveBeenCalled();
    expect(button("Roll back").query()).toBeNull();
    await screen.rerender(view({ phase: "building", operation: "update", reopenRequired: true }));
    await expect
      .element(screen.getByRole("progressbar", { name: "Updating… Browser Element Picker" }))
      .toBeVisible();
    expect(screen.container.querySelector('svg[class*="animate-spin"]')).not.toBeNull();
    await screen.rerender(view({ phase: "failed", reopenRequired: true }));
    await expect.element(button("Retry Browser Element Picker")).toBeEnabled();
    for (const installed of [true, false]) {
      await screen.rerender(
        view({ installed, phase: installed ? "installed" : "idle", reopenRequired: true }),
      );
      await expect.element(screen.getByText("Reopen to finish updating")).toBeVisible();
      expect(screen.container.textContent).not.toMatch(/Installed|Ready|Undo/);
      expect(screen.container.querySelector("svg.lucide-check")).toBeNull();
      expect(updateButton.query()).toBeNull();
      expect(button("Get Browser Element Picker").query()).toBeNull();
    }
  },
);

it.each([
  {
    name: "Simple Sidebar",
    previous: "3dad47ac443b0444f35c45e2302421cedbfd9d9eb905e0ac316e413db911058a",
    current: "ae2616955742685b8c1e6b2f76efc7a8b5b2cf3fdcd23899cdd4a98995da1434",
  },
  {
    name: "Simple Sidebar",
    previous: "878d7507a9f958ad1d98c7b4e3b11baba91004f1d6bf306e889c6f1b3c44d60e",
    current: "6afcb261248ac0e5a4338a2bac37258a489d715cd6595dd61d423e4d61d600ad",
  },
  {
    name: "Simple Sidebar",
    previous: "ae2616955742685b8c1e6b2f76efc7a8b5b2cf3fdcd23899cdd4a98995da1434",
    current: "6afcb261248ac0e5a4338a2bac37258a489d715cd6595dd61d423e4d61d600ad",
  },
  {
    name: "Simple Sidebar",
    previous: "6afcb261248ac0e5a4338a2bac37258a489d715cd6595dd61d423e4d61d600ad",
    current: "24e1274390c094a7db7a6eb95ba3ca67735a281471f3ee89b9f4ea7cce0e3c91",
  },
  {
    name: "Simple Sidebar",
    previous: "24e1274390c094a7db7a6eb95ba3ca67735a281471f3ee89b9f4ea7cce0e3c91",
    current: "623903d11baca80b1fc1acdb049c0db9ea7070af897854a8fe101dc93b21bd32",
  },
  {
    name: "Simple Sidebar",
    previous: "623903d11baca80b1fc1acdb049c0db9ea7070af897854a8fe101dc93b21bd32",
    current: "b7aff61ae760dd7f48dd74d313e4b6fafa6a615e53dbf4de93a029f6ef1b1a35",
  },
  {
    name: "Simple Sidebar",
    previous: "b7aff61ae760dd7f48dd74d313e4b6fafa6a615e53dbf4de93a029f6ef1b1a35",
    current: "be90bec3a1795df7456d3c71f2774bd137957e8051fe113863488d247c6c8e71",
  },
  {
    name: "Inbox",
    previous: "a4122f8d558fa30dbdc1ab822c26e81aaf8f19d029a7fdc7dd5e1943cbdfe5e0",
    current: "37a7b7b552b864251388300755d495f8671b76d1e678b359936ad3fa1272a343",
  },
  {
    name: "Inbox",
    previous: "37a7b7b552b864251388300755d495f8671b76d1e678b359936ad3fa1272a343",
    current: "e414efec6ab3ff0022750ddadf931df1277d75e6597d541c4a1ec8af1cdb804c",
  },
  {
    name: "Simple Sidebar",
    previous: "878d7507a9f958ad1d98c7b4e3b11baba91004f1d6bf306e889c6f1b3c44d60e",
    current: "3dad47ac443b0444f35c45e2302421cedbfd9d9eb905e0ac316e413db911058a",
  },
  {
    name: "Inbox",
    previous: "dc35d30fe5ef2fc18b3c6039b8ca224edc5ae21f58c09d5cc1add6c3829aba2b",
    current: "a4122f8d558fa30dbdc1ab822c26e81aaf8f19d029a7fdc7dd5e1943cbdfe5e0",
  },
])("keeps $name open when Update replaces the reviewed ID", async ({ name, previous, current }) => {
  const item: ReviewedMod = {
    id: "t3:" + previous,
    appId: "t3",
    name,
    description: "Example",
    phase: "installed",
    installed: true,
    updateAvailable: true,
    canUndo: false,
  };
  const neighbor: ReviewedMod =
    name === "Simple Sidebar"
      ? {
          ...item,
          name: "Inbox",
          id: "t3:dc35d30fe5ef2fc18b3c6039b8ca224edc5ae21f58c09d5cc1add6c3829aba2b",
        }
      : {
          ...item,
          name: "Simple Sidebar",
          id: "t3:878d7507a9f958ad1d98c7b4e3b11baba91004f1d6bf306e889c6f1b3c44d60e",
        };
  using agent = updateAgent(item.appId, item.id);
  const attempt = { id: "update-" + previous, requestedId: item.id, operation: "update" } as const;
  let updating = false;
  source.mockReset().mockImplementation(async ({ action }) => {
    if (action === "reviewedUpdate") updating = true;
    const row = updating
      ? {
          ...item,
          phase: "building",
          operation: "update",
          attempt: { ...attempt, phase: "pending" },
        }
      : { ...item };
    return { reviewedStatus: { items: [{ ...neighbor }, row], busy: updating, canRetry: false } };
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <T3Editor visible drawer />
    </GTProvider>,
  );
  await expect.element(button("Update " + name)).toBeEnabled();
  expect(button(name).element().closest("article")!.getBoundingClientRect().height).toBeLessThan(
    80,
  );
  await button(name).click();
  await button("Update " + name).click();
  const card = screen.getByRole("article", { name, exact: true });
  await expect.element(card.getByRole("progressbar", { name: "Updating… " + name })).toBeVisible();
  expect(agent.receipts).toEqual([]);
  updating = false;
  item.attempt = { ...attempt, phase: "committed" };
  item.id = "t3:" + current;
  item.updateAvailable = false;
  item.reopenRequired = true;
  await act(() => {
    window.dispatchEvent(new Event("launcher-mods-changed"));
  });
  await expect.element(card.getByText("Reopen to finish updating")).toBeVisible();
  await vi.waitFor(() => expect(agent.receipts).toEqual(["ok"]));
  await expect.element(button("Back to mods")).toBeVisible();
  expect(button("Build preview").query()).toBeNull();
  expect(button("Update " + name).query()).toBeNull();
  expect(
    source.mock.calls.filter(([request]) =>
      ["reviewedInstall", "reviewedUpdate", "reviewedRemove"].includes(request.action),
    ),
  ).toEqual([[{ action: "reviewedUpdate", ids: ["t3:" + previous] }]]);
  item.reopenRequired = false;
  await act(() => {
    window.dispatchEvent(new Event("launcher-mods-changed"));
  });
  await expect.element(card.getByText("Installed", { exact: true })).toBeVisible();
  await button("Back to mods").click();
  await expect.element(button(name)).toBeVisible();
  await expect.element(button("Manage " + name)).toBeVisible();
  await expect.element(button("Update " + neighbor.name)).toBeEnabled();
});

it("updates a saved Excalidraw edition once and retains both mods and rollback", async () => {
  const updated = vi.fn();
  const code = {
    ...patch("excalidraw"),
    name: "Code window",
    installed: true,
    phase: "installed",
    canUndo: true,
  };
  const dark = {
    ...code,
    id: "excalidraw:cf3d62a9ebd63572aa89f46911ba4369303957108a446e9b73776e65179ecd86",
    name: "Fixed Dark Mode",
    canUndo: false,
  };
  const status = {
    prepared: true,
    saved: true,
    version: "2",
    activeVersion: "1",
    updatePending: true,
    preview: false,
    previewing: false,
    canRollback: true,
  };
  const upgrade = Promise.withResolvers<void>();
  source.mockReset().mockImplementation(async ({ action }) => {
    if (action === "editorStatus") return { ...status };
    if (action === "editorCheckpoints") return { dirty: false };
    if (action === "editorUpgrade") {
      await upgrade.promise;
      status.updatePending = false;
      status.activeVersion = status.version;
      return { ...status };
    }
    return { reviewedStatus: { busy: false, canRetry: false, items: [code, dark] } };
  });
  const view = <Drawer id="excalidraw" onEditionChange={updated} />;
  await using screen = await render(view);
  const update = button("Update Excalidraw");
  const installed = () => screen.getByRole("button", { name: /^Manage / });
  await expect.element(installed()).toHaveLength(2);
  await expect.element(update).toBeEnabled();
  const writes = () =>
    source.mock.calls
      .map(([request]) => request)
      .filter(
        ({ action }) =>
          !["modRevoked", "reviewedList", "editorStatus", "editorCheckpoints"].includes(action),
      );
  expect(writes()).toEqual([]);
  await update.click();
  await expect
    .element(screen.getByRole("progressbar", { name: "Updating… Excalidraw" }))
    .toBeVisible();
  await screen.rerender(<div />);
  await screen.rerender(view);
  await expect
    .element(screen.getByRole("progressbar", { name: "Updating… Excalidraw" }))
    .toBeVisible();
  await act(async () => {
    upgrade.resolve();
    await upgrade.promise;
  });
  await vi.waitFor(() => expect(updated).toHaveBeenCalledOnce());
  await expect.element(update).not.toBeInTheDocument();
  await screen.rerender(<div />);
  await screen.rerender(view);
  await vi.waitFor(() =>
    expect(source.mock.calls.filter(([r]) => r.action === "editorStatus").length).toBeGreaterThan(
      1,
    ),
  );
  for (const name of ["Code window", "Fixed Dark Mode"]) {
    await expect
      .element(
        screen
          .getByRole("article", { name, exact: true })
          .getByRole("button", { name: "Manage " + name }),
      )
      .toBeVisible();
  }
  await expect.element(update).not.toBeInTheDocument();
  await button("Code window").click();
  await expect.element(button("Roll back")).toBeEnabled();
  await button("Back to mods").click();
  await button("Custom mods").click();
  await lent("excalidraw", "restore");
  expect(runBackgroundAction).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ appId: "excalidraw", action: "update", modId: "source-edition" }),
  );
  expect(writes()).toEqual([{ action: "editorUpgrade", id: "excalidraw" }]);
});

it("offers Reopen after updating an open SolidCraft without remounting its document", async () => {
  const app = editors.find((entry) => entry.id === "solidcraft")!;
  const reload = vi.fn();
  const status = {
    prepared: true,
    saved: true,
    version: "0.62.0",
    activeVersion: "0.61.0",
    updatePending: true,
  };
  source.mockReset().mockImplementation(async ({ action }) => {
    if (action === "editorStatus") return { ...status };
    if (action === "editorCheckpoints") return { dirty: false };
    if (action === "editorUpgrade") {
      status.activeVersion = status.version;
      status.updatePending = false;
      return { ...status };
    }
    return { reviewedStatus: { busy: false, canRetry: false, items: [] } };
  });
  await acquire({ ...app, url: "about:blank" }, "open");
  try {
    await using screen = await render(<Drawer id={app.id} onEditionChange={reload} />);
    await button("Update SolidCraft").click();
    await expect
      .element(screen.getByText("Updates applied. Reopen SolidCraft to use them."))
      .toBeVisible();
    await expect.element(button("Reopen")).toBeEnabled();
    expect(liveTab(app.id)?.pendingMods).toContain("source-edition");
    expect(reload).not.toHaveBeenCalled();
  } finally {
    closeEditor(app.id);
  }
});

it("shows both installed mods and one preview notice without exposing either update path", async () => {
  const disabledReason = "Keep or discard your preview first.";
  const spec = editorSourceById("excalidraw")!;
  const slides = spec.additionalReviewedPatches!.find((entry) => entry.name === "Present frames")!;
  const code = {
    ...patch("excalidraw"),
    name: spec.name,
    description: "",
    installed: true,
    phase: "installed",
    canUndo: true,
    canAdapt: false,
    drift: false,
    disabledReason,
  };
  const items = [
    {
      ...code,
      id: "excalidraw:" + slides.sha256,
      name: slides.name,
      description: slides.description,
      canUndo: false,
    },
    code,
  ];
  source.mockReset().mockImplementation(async ({ action }) =>
    action === "editorStatus"
      ? {
          prepared: true,
          saved: true,
          updatePending: true,
          preview: true,
          previewing: false,
          canRollback: true,
        }
      : { reviewedStatus: { items, busy: false, canRetry: false } },
  );
  await using screen = await render(<Drawer id="excalidraw" />);
  const notice = screen.getByText("Save or discard your unsaved edits in Custom mods first.");
  await expect.element(notice).toHaveLength(1);
  for (const name of ["Code window", "Present frames"]) {
    await expect.element(button("Manage " + name)).toBeDisabled();
  }
  expect(screen.getByText(disabledReason).query()).toBeNull();
  expect(screen.getByRole("alert").query()).toBeNull();
  expect(button("Roll back").query()).toBeNull();
  await page.screenshot({ path: "test-results/choice-preview-lock.png" });
  await button("Code window").click();
  await expect.element(button("Roll back")).toBeDisabled();
  await expect.element(button("Remove Code window")).toBeDisabled();
  expect(screen.getByText(disabledReason).query()).toBeNull();
  await button("Back to mods").click();
  await button("Custom mods").click();
  await lent("excalidraw", "review");
  await lent("excalidraw", "restore");
  await expect
    .element(screen.getByRole("button", { name: "Update and replay", exact: true }))
    .not.toBeInTheDocument();
  await button("Back to mods").click();
  await expect.element(button("Update Excalidraw")).not.toBeInTheDocument();
  await expect.element(notice).toBeVisible();
  expect(
    source.mock.calls
      .map(([request]) => request.action)
      .filter(
        (action) =>
          action !== "modRevoked" && action !== "reviewedList" && action !== "editorStatus",
      ),
  ).toEqual([]);
});

it("shows a single Code window ring through Get, failure, retry and success", async () => {
  const item = { ...patch("excalidraw"), name: "Excalidraw" };
  const install = Promise.withResolvers<void>();
  const retry = Promise.withResolvers<void>();
  const calls: string[] = [];
  source.mockReset().mockImplementation(async ({ action }) => {
    if (action === "editorStatus") return { prepared: true, hasReviewedPatch: true };
    if (action === "reviewedInstall" && !calls.length) {
      calls.push(action);
      await install.promise;
      item.phase = "building";
    } else if (action === "reviewedInstall") {
      calls.push(action);
      await retry.promise;
      Object.assign(item, { installed: true, phase: "installed", error: undefined });
    }
    return {
      reviewedStatus: {
        items: [{ ...item }],
        busy: item.phase === "building",
        canRetry: item.phase === "failed",
      },
    };
  });
  await using screen = await render(<Drawer id="excalidraw" />);
  const get = button("Get Code window");
  await expect.element(get).toBeEnabled();
  const target = get.element() as HTMLButtonElement;
  await act(() => {
    target.click();
    target.click();
  });
  const pending = screen.getByRole("progressbar", { name: "Preparing… Code window" });
  await expect.element(pending).toBeVisible();
  expect(pending.element().hasAttribute("aria-valuenow")).toBe(false);
  expect(button("Cancel Code window").query()).toBeNull();
  expect(calls).toEqual(["reviewedInstall"]);
  expect(modJobStore.list().find((job) => job.items[0]?.id === item.id)?.items[0]?.name).toBe(
    "Code window",
  );
  install.resolve();
  const cancel = button("Cancel Code window");
  await expect.element(cancel).toBeEnabled();
  await cancel.hover();
  await expect
    .element(screen.getByRole("progressbar", { name: "Installing… Code window" }))
    .toBeVisible();
  await button("Code window").click();
  await expect.element(cancel).toBeEnabled();
  Object.assign(item, { phase: "failed", error: "Free space and retry." });
  await act(() => {
    window.dispatchEvent(new Event("launcher-mods-changed"));
  });
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Free space and retry.");
  await expect.element(screen.getByRole("progressbar")).not.toBeInTheDocument();
  await button("Get Code window").click();
  await expect.element(pending).toBeVisible();
  expect(screen.getByRole("alert").query()).toBeNull();
  retry.resolve();
  await expect.element(button("Remove Code window")).toBeEnabled();
  await expect.element(screen.getByRole("progressbar")).not.toBeInTheDocument();
  expect(calls).toEqual(["reviewedInstall", "reviewedInstall"]);
});

it.each([
  ["opendesign", "Design feedback"],
  ["presenton", "Deck feedback"],
  ["openpencil", "Agent mentions"],
  ["openslide", "Agent mentions"],
  ["posthog", "Pin baseline"],
] as const)(
  "lets the user install and undo the %s dashboard or comment mod from its own card",
  async (id, title) => {
    const item = patch(id);
    expect(item.id).toMatch(/:[a-f0-9]{64}$/);
    source.mockReset().mockImplementation(async ({ action }) => {
      if (action === "editorStatus") return { prepared: true, hasReviewedPatch: true };
      if (action === "reviewedInstall")
        Object.assign(item, { phase: "installed", installed: true, canUndo: true });
      if (action === "reviewedUndo") Object.assign(item, patch(id));
      return { reviewedStatus: { items: [{ ...item }], busy: false, canRetry: false } };
    });
    await using screen = await render(<Drawer id={id} />);
    const get = screen.getByRole("button", { name: "Get " + title, exact: true });
    await expect.element(get).toBeVisible();
    await button(title).click();
    await get.click();
    await vi.waitFor(() =>
      expect(source).toHaveBeenCalledWith({
        action: "reviewedInstall",
        authorized: true,
        ids: [item.id],
      }),
    );
    await button("Roll back").click();
    expect(source).toHaveBeenCalledWith({ action: "reviewedUndo", ids: [id] });
    await expect.element(get).toBeVisible();
  },
);

it("shows Get before installed mods and keeps Manage available while a reopen is pending", async () => {
  const photoMod = (name: string) => ({
    ...patch("photocraft"),
    name,
    id:
      "photocraft:" +
      editorSourceById("photocraft")!.additionalReviewedPatches!.find((mod) => mod.name === name)!
        .sha256,
  });
  const installed = {
    ...photoMod("Darkroom Layout"),
    installed: true,
    phase: "installed",
    reopenRequired: true,
    canUndo: true,
  };
  const available = photoMod("Check fringes");
  source.mockReset().mockImplementation(async () => ({
    reviewedStatus: { items: [installed, available], busy: false, canRetry: false },
  }));
  await using screen = await render(<Drawer id="photocraft" />);
  const manage = button("Manage Darkroom Layout");
  await expect.element(manage).toBeVisible();
  const heading = screen.getByRole("heading", { name: "Installed" }).element();
  for (const name of ["Check fringes", "Agent mentions for PhotoCraft"]) {
    expect(
      button("Get " + name)
        .element()
        .compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  }
  expect(
    heading.compareDocumentPosition(manage.element()) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  await manage.click();
  await expect.element(page.getByRole("menuitem", { name: "Uninstall mod" })).toBeVisible();
  await expect.element(page.getByRole("menuitem", { name: "Undo last change" })).toBeVisible();
});
