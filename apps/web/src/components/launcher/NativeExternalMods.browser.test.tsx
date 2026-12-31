import "../../../test/storeAgent";
import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render, type Screen } from "../../../test/render";
import { BloodBrowserWarning } from "./BloodBrowserWarning";
import { HandyTranscriptTools } from "./HandyTranscriptTools";
import { isAppInstalled, useLibrary } from "./library";
import { modIcon } from "./ModArtwork";
import { nativeExternalCatalog, nativeExternalListing } from "./nativeExternalClient";
import { NativeExternalDetailMods } from "./NativeExternalMods";

const recovery = vi.hoisted(() => ({
  hasBackgroundAction: vi.fn(() => false),
  useBackgroundAction: () => ({ threadId: "restore" }),
  openBackgroundAction: vi.fn(async () => true),
  runBackgroundAction: vi.fn(
    async (request: Parameters<typeof import("./backgroundAction").runBackgroundAction>[0]) => {
      request.onThread?.({} as Parameters<NonNullable<typeof request.onThread>>[0]);
      return request.execute(new AbortController().signal);
    },
  ),
}));
vi.mock("./backgroundAction", async (original) => ({
  ...(await original<typeof import("./backgroundAction")>()),
  ...recovery,
}));

const source = vi.hoisted(() => vi.fn());
const confirm = vi.hoisted(() => vi.fn());

const openModChat = vi.hoisted(() => vi.fn());
vi.mock("./modAppChat", async (original) => ({
  ...(await original<typeof import("./modAppChat")>()),
  openModChat,
}));
vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  readPrimaryEnvironmentId: () => "local",
  usePrimaryEnvironmentId: () => "local",
}));
const openPromptChat = vi.hoisted(() => vi.fn());

vi.mock("./sourceClient", () => ({ hasT3: true, hasSource: true, source }));
vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: confirm }));

vi.mock("./useSourceChat", () => ({ useSourceChat: () => openPromptChat }));

function makeStatus(
  id: "zed" | "ghostty",
  overrides: {
    installed?: boolean;
    enabledMods?: readonly string[];
    canRollbackEdit?: boolean;
  } = {},
) {
  const enabled = new Set(overrides.enabledMods ?? []);
  const mods =
    id === "zed"
      ? [
          {
            id: "agent-tasks",
            name: "Ask from Zed",
            summary:
              "Save selected code with its file name and line number from Zed’s task runner.",
            enabled: enabled.has("agent-tasks"),
          },
        ]
      : [
          {
            id: "toggle-tabs",
            name: "Toggle tabs",
            summary: "Switch between tabs.",
            enabled: enabled.has("toggle-tabs"),
          },
          {
            id: "assistant-handoff",
            name: "Assistant scrollback & screen handoff",
            summary: "Exports scrollback or screen for an assistant.",
            enabled: enabled.has("assistant-handoff"),
          },
          {
            id: "macos-comfort",
            name: "macOS comfort & quick terminal",
            summary: "Sets macOS defaults and quick terminal.",
            enabled: enabled.has("macos-comfort"),
          },
        ];
  return {
    id,
    supported: true,
    installed: overrides.installed ?? false,
    source: overrides.installed ? ("managed" as const) : null,
    appPath: overrides.installed ? `/profile/${id}` : null,
    version: overrides.installed ? (id === "zed" ? "1.33.0" : "1.4.0") : null,
    pinnedVersion: id === "zed" ? "1.33.0" : "1.4.0",
    verified: overrides.installed ?? false,
    teamId: overrides.installed ? "TEAMID0001" : null,
    running: false,
    profileDir: `/profile/${id}/profile`,
    editableWorkspace: id === "zed" ? "/profile/zed/profile/config" : "/profile/ghostty/profile",
    canRollbackEdit: overrides.canRollbackEdit ?? false,
    hasProfileChanges: overrides.canRollbackEdit ?? false,
    enabledMods: [...enabled],
    mods,
  };
}

it("installs Zed on first mod Get, toggles starter mods and runs reversible prompt customization", async () => {
  source.mockReset();
  confirm.mockReset();
  openPromptChat.mockReset();

  let installed = false;
  let enabledMods: string[] = [];
  let canRollbackEdit = false;

  source.mockImplementation(
    async (req: { action: string; id?: "zed" | "ghostty"; slug?: string; enabled?: boolean }) => {
      if (req.action === "nativeExternalInstall") installed = true;
      if (req.action === "nativeExternalSetMod" && req.slug) {
        enabledMods = req.enabled
          ? [...new Set([...enabledMods, req.slug])]
          : enabledMods.filter((item) => item !== req.slug);
      }
      if (req.action === "nativeExternalPrepareEdit") {
        canRollbackEdit = true;
        return {
          nativeExternal: makeStatus("zed", { installed, enabledMods, canRollbackEdit }),
          workspace: "/profile/zed/profile/config",
          prompt: "Zed · Isolated profile customization",
        };
      }
      if (req.action === "nativeExternalRollbackEdit") {
        canRollbackEdit = false;
      }
      return {
        nativeExternal: makeStatus("zed", { installed, enabledMods, canRollbackEdit }),
      };
    },
  );
  confirm.mockResolvedValue(true);

  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <NativeExternalDetailMods appId="zed" appName="Zed" />
    </GTProvider>,
  );

  const getMod = screen.getByRole("button", { name: "Get Ask from Zed" });
  await getMod.click();
  await expect.element(screen.getByRole("button", { name: "Manage Ask from Zed" })).toBeEnabled();
  expect(isAppInstalled("zed")).toBe(true);

  await screen.getByRole("button", { name: "Manage Ask from Zed" }).click();
  await page.getByRole("menuitem", { name: "Uninstall mod", exact: true }).click();
  await expect.element(getMod).toBeEnabled();

  await screen.getByRole("button", { name: "Customize with a prompt" }).click();
  expect(openPromptChat).toHaveBeenCalledWith(
    "/profile/zed/profile/config",
    "Zed · Isolated profile customization",
  );

  await screen.getByRole("button", { name: "Undo prompt edits" }).click();
  expect(confirm).toHaveBeenCalledOnce();
  expect(source).toHaveBeenCalledWith({ action: "nativeExternalRollbackEdit", id: "zed" });
  await expect.element(screen.getByText("Restored previous Zed profile files.")).toBeVisible();
});

it("clears busy state on prompt edit failure, rollback cancellation, and rollback failure", async () => {
  source.mockReset();
  confirm.mockReset();
  openPromptChat.mockReset();

  source.mockImplementation(async (req: { action: string }) => {
    if (req.action === "nativeExternalStatus") {
      return {
        nativeExternal: makeStatus("zed", { installed: true, canRollbackEdit: true }),
      };
    }
    if (req.action === "nativeExternalPrepareEdit") {
      throw new Error("Invalid settings.json");
    }
    if (req.action === "nativeExternalRollbackEdit") {
      throw new Error("Backup missing");
    }
    return {
      nativeExternal: makeStatus("zed", { installed: true, canRollbackEdit: true }),
    };
  });

  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <NativeExternalDetailMods appId="zed" appName="Zed" />
    </GTProvider>,
  );

  const customize = screen.getByRole("button", { name: "Customize with a prompt" });
  const undo = screen.getByRole("button", { name: "Undo prompt edits" });
  await expect.element(customize).toBeEnabled();
  await expect.element(undo).toBeEnabled();

  // Rejection during prompt customization shows error and re-enables buttons.
  await customize.click();
  await expect.element(screen.getByText("Invalid settings.json")).toBeVisible();
  await expect.element(customize).toBeEnabled();
  await expect.element(undo).toBeEnabled();

  // Cancelling rollback confirmation (false or undefined) returns early without calling IPC and re-enables buttons.
  confirm.mockResolvedValueOnce(false);
  await undo.click();
  await expect.element(undo).toBeEnabled();
  expect(source).not.toHaveBeenCalledWith({ action: "nativeExternalRollbackEdit", id: "zed" });

  confirm.mockReturnValueOnce(undefined);
  await undo.click();
  await expect.element(undo).toBeEnabled();
  expect(source).not.toHaveBeenCalledWith({ action: "nativeExternalRollbackEdit", id: "zed" });

  expect(recovery.runBackgroundAction).not.toHaveBeenCalled();
  // Recovery never exposes the IPC error or replays a destructive transaction.
  confirm.mockResolvedValueOnce(true);
  await undo.click();
  await expect.element(screen.getByText("Could not verify the restored profile.")).toBeVisible();
  expect(document.body.textContent).not.toContain("Backup missing");
  expect(
    source.mock.calls.filter(([req]) => req.action === "nativeExternalRollbackEdit"),
  ).toHaveLength(1);
  expect(recovery.runBackgroundAction).toHaveBeenCalledOnce();
  expect(recovery.openBackgroundAction).not.toHaveBeenCalled();
  expect(openPromptChat).not.toHaveBeenCalled();
  await expect.element(undo).toBeEnabled();
  await expect.element(customize).toBeEnabled();
});

it.each([
  ["zen", "Zen Browser", "compact-sidebar", "Compact sidebar"],
  ["brave", "Brave Browser", "vertical-tabs", "Vertical tabs"],
] as const)(
  "keeps an installed retired %s layout manageable with prompt edits and undo",
  async (id, name, slug, label) => {
    source.mockReset();
    openPromptChat.mockReset();
    confirm.mockReset().mockResolvedValue(true);
    let installed = true;
    let enabled = true;
    let canRollbackEdit = false;
    const workspace = "/isolated/" + id + "/layout";
    source.mockImplementation(
      async (request: { action: string; id: string; slug?: string; enabled?: boolean }) => {
        expect(request.id).toBe(id);
        if (request.action === "nativeExternalInstall") installed = true;
        if (request.action === "nativeExternalSetMod") {
          expect(installed).toBe(true);
          expect(request.slug).toBe(slug);
          enabled = request.enabled === true;
        }
        if (request.action === "nativeExternalPrepareEdit") canRollbackEdit = true;
        if (request.action === "nativeExternalRollbackEdit") canRollbackEdit = false;
        return {
          nativeExternal: {
            id,
            installed,
            supported: true,
            editableWorkspace: workspace,
            canRollbackEdit,
            hasProfileChanges: canRollbackEdit,
            mods: [{ id: slug, enabled }],
          },
          workspace,
          prompt: "Customize layout",
        };
      },
    );
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <NativeExternalDetailMods appId={id} appName={name} />
      </GTProvider>,
    );
    await expect.element(screen.getByRole("button", { name: "Manage " + label })).toBeEnabled();
    await screen.getByRole("button", { name: "Customize with a prompt" }).click();
    await expect.poll(() => openPromptChat.mock.calls).toEqual([[workspace, "Customize layout"]]);
    await screen.getByRole("button", { name: "Undo prompt edits" }).click();
    await expect
      .element(screen.getByRole("button", { name: "Undo prompt edits" }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Manage " + label })).toBeEnabled();
  },
);

it.each([
  ["zen", "Zen Browser", "compact-sidebar", "Compact sidebar", "ask-my-tabs", "Ask across tabs"],
  [
    "brave",
    "Brave Browser",
    "vertical-tabs",
    "Vertical tabs",
    "compact-chrome",
    "Compact tabs and bookmarks",
  ],
] as const)(
  "does not offer withheld %s mods to someone who has not turned them on",
  async (id, name, slug, label, withheldId, withheld) => {
    source.mockReset();
    source.mockResolvedValue({
      nativeExternal: {
        id,
        installed: true,
        supported: true,
        editableWorkspace: "/isolated/" + id,
        canRollbackEdit: false,
        mods: [
          { id: slug, enabled: false },
          { id: withheldId, enabled: false },
        ],
      },
    });
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <NativeExternalDetailMods appId={id} appName={name} />
      </GTProvider>,
    );
    expect(screen.getByRole("button", { name: "Get " + withheld }).query()).toBeNull();
    expect(screen.getByRole("button", { name: "Get " + label }).query()).toBeNull();
  },
);

it("shows a clear not-working state for existing Zen add-on mods and lets users turn them off", async () => {
  source.mockReset();
  const enabled = new Set<string>(["link-scrolling"]);
  source.mockImplementation(
    async (req: { action: string; id: string; slug?: string; enabled?: boolean }) => {
      if (req.action === "nativeExternalSetMod" && req.slug) {
        if (req.enabled) enabled.add(req.slug);
        else enabled.delete(req.slug);
      }
      return {
        nativeExternal: {
          id: "zen",
          installed: true,
          running: true,
          supported: true,
          canRollbackEdit: false,
          enabledMods: [],
          mods: [
            {
              id: "link-scrolling",
              name: "Link scrolling",
              summary: "Scroll two versions of a document together in split view.",
              enabled: enabled.has("link-scrolling"),
              unavailable: "This mod isn't available in Zen yet.",
            },
          ],
        },
      };
    },
  );
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <NativeExternalDetailMods appId="zen" appName="Zen Browser" />
    </GTProvider>,
  );
  await expect
    .element(screen.getByText("Not working. This mod isn’t available in Zen yet."))
    .toBeVisible();
  expect(screen.getByText("Active in your isolated Zen Browser profile.").query()).toBeNull();
  await screen.getByRole("button", { name: "Manage Link scrolling" }).click();
  await page.getByRole("menuitem", { name: "Uninstall mod", exact: true }).click();
  await expect.poll(() => enabled.has("link-scrolling")).toBe(false);
  expect(source).toHaveBeenCalledWith({
    action: "nativeExternalSetMod",
    id: "zen",
    slug: "link-scrolling",
    enabled: false,
  });
});

it("warns about offline testing and links to the pinned Blood security guidance", async () => {
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <BloodBrowserWarning />
    </GTProvider>,
  );
  const note = screen.getByRole("note").element();
  expect(note.textContent).toContain("Offline testing only");
  expect(note.textContent).toContain("Never enter passwords");
  expect(note.querySelector("a")?.href).toBe(
    "https://github.com/context-dot-dev/blood-browser/blob/v0.1.14/SECURITY.md",
  );
});

it("resolves distinct native mod artwork for compact rows and catalog entries", () => {
  const icons = new Set<string>();
  for (const app of nativeExternalCatalog) {
    for (const mod of nativeExternalListing(app.id)?.mods ?? []) {
      const id = app.id + ":" + mod.id;
      const icon = modIcon(id);
      expect(icon, id).toBeTruthy();
      expect(icon, id).toBe(modIcon(app.id + "-" + mod.id));
      expect(icons.has(icon!), id).toBe(false);
      icons.add(icon!);
    }
  }
});

it("disables both tools on a newer OpenWhispr until compatibility is checked", async () => {
  source.mockReset().mockResolvedValue({
    nativeExternal: {
      id: "openwhispr",
      installed: true,
      supported: true,
      version: "1.12.10",
      pinnedVersion: "1.12.8",
      mods: [
        { id: "transcript-corrections", enabled: false },
        { id: "caption-check", enabled: false },
      ],
    },
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <NativeExternalDetailMods appId="openwhispr" appName="OpenWhispr" />
    </GTProvider>,
  );
  for (const name of ["Get Fix transcript terms", "Get Check captions"]) {
    await expect.element(screen.getByRole("button", { name })).toBeDisabled();
  }
});

it("shows native app mods with their pictures and independent toggles", async () => {
  await page.viewport(1200, 900);
  for (const [appId, appName, expectedMods] of [
    [
      "audacity",
      "Audacity",
      [
        ["detect-plosives", "Detect plosives"],
        ["tame-sibilance", "Tame sibilance"],
      ],
    ],
    [
      "openwhispr",
      "OpenWhispr",
      [
        ["transcript-corrections", "Fix transcript terms"],
        ["caption-check", "Check captions"],
      ],
    ],
    [
      "hex",
      "Hex",
      [
        ["batch-transcription", "Batch transcription"],
        ["document-vocabulary", "Vocabulary from writing"],
      ],
    ],
    [
      "handy",
      "Handy",
      [
        ["spoken-formatting", "Spoken formatting"],
        ["voice-snippets", "Voice snippets"],
      ],
    ],
    ["helio", "Helio", [["arpeggio-patterns", "Arpeggio patterns"]]],
  ] as const) {
    source.mockReset();
    const enabled = new Set<string>();
    source.mockImplementation(
      async (req: { action: string; id: string; slug?: string; enabled?: boolean }) => {
        if (req.action === "nativeExternalSetMod" && req.slug) {
          if (req.enabled) enabled.add(req.slug);
          else enabled.delete(req.slug);
        }
        return {
          nativeExternal: {
            id: appId,
            installed: true,
            supported: true,
            canRollbackEdit: false,
            enabledMods: [...enabled],
            mods: expectedMods.map(([id, name]) => ({
              id,
              name,
              summary: name,
              enabled: enabled.has(id),
            })),
          },
        };
      },
    );

    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <div className="bg-background text-foreground p-6">
          <NativeExternalDetailMods appId={appId} appName={appName} />
        </div>
      </GTProvider>,
    );

    // Tiles show the screenshot and the app icon. Rows show the mod icon.
    const tiles = appId === "audacity" ? 2 : 0;
    expect(screen.container.querySelectorAll("[data-mod-card]")).toHaveLength(tiles);
    for (const [index, [modId, modName]] of expectedMods.entries()) {
      const card = screen.getByRole("article", { name: modName, exact: true }).element();
      const imgs = Array.from(card.querySelectorAll("img"));
      expect(imgs.length, `${appId}:${modId} images`).toBeGreaterThanOrEqual(index < tiles ? 2 : 1);
      await Promise.all(imgs.map((img) => img.decode()));
      await expect.element(screen.getByRole("button", { name: `Get ${modName}` })).toBeEnabled();
    }

    // Independent selection: enable only the first mod; all others remain unselected
    const [[firstId, firstName], ...remainingMods] = expectedMods;
    await screen.getByRole("button", { name: `Get ${firstName}` }).click();
    await expect.element(screen.getByRole("button", { name: `Manage ${firstName}` })).toBeEnabled();
    for (const [, name] of remainingMods) {
      await expect.element(screen.getByRole("button", { name: `Get ${name}` })).toBeEnabled();
    }
    expect(source).toHaveBeenCalledWith({
      action: "nativeExternalSetMod",
      id: appId,
      slug: firstId,
      enabled: true,
    });
  }
});

it("explains Ghostty Accessibility access before enabling the last-tab shortcut", async () => {
  source.mockReset();
  confirm.mockReset().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  source.mockImplementation(async (request: { enabled?: boolean }) => ({
    nativeExternal: makeStatus("ghostty", {
      installed: true,
      enabledMods: request.enabled ? ["toggle-tabs"] : [],
    }),
  }));
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <NativeExternalDetailMods appId="ghostty" appName="Ghostty" />
    </GTProvider>,
  );
  const get = screen.getByRole("button", { name: "Get Toggle tabs" });
  await expect
    .element(
      screen.getByText(
        "Jump straight between logs and a shell even when six other tabs sit between them.",
      ),
    )
    .toBeVisible();
  const card = screen.container.querySelector('[data-mod-card="ghostty:toggle-tabs"]');
  const images = Array.from(card?.querySelectorAll("img") ?? []);
  await Promise.all(images.map((image) => image.decode()));
  expect(images.some((image) => image.naturalWidth * 10 === image.naturalHeight * 16)).toBe(true);
  await get.click();
  await vi.waitFor(() =>
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/Accessibility.*⌘B/)),
  );
  expect(source).not.toHaveBeenCalledWith(
    expect.objectContaining({ action: "nativeExternalSetMod" }),
  );
  await get.click();
  await expect.element(screen.getByRole("button", { name: "Manage Toggle tabs" })).toBeEnabled();
  expect(source).toHaveBeenLastCalledWith({
    action: "nativeExternalSetMod",
    id: "ghostty",
    slug: "toggle-tabs",
    enabled: true,
  });
});

it("does not start customization after a declined host installation", async () => {
  source.mockReset().mockResolvedValue({ nativeExternal: makeStatus("zed", { installed: false }) });
  openPromptChat.mockClear();
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <NativeExternalDetailMods appId="zed" appName="Zed" />
    </GTProvider>,
  );
  const customize = screen.getByRole("button", { name: "Customize with a prompt" });
  await customize.click();
  await vi.waitFor(() =>
    expect(source).toHaveBeenCalledWith({ action: "nativeExternalInstall", id: "zed" }),
  );
  await expect.element(customize).toBeEnabled();
  expect(source).not.toHaveBeenCalledWith(
    expect.objectContaining({ action: "nativeExternalPrepareEdit" }),
  );
  expect(openPromptChat).not.toHaveBeenCalled();
});

it.each([1100, 340])(
  "keeps the Zed card, adjacent cards and Get position stable at %i px",
  async (width) => {
    openModChat.mockClear();
    await page.viewport(1280, 960);
    const save = Promise.withResolvers<void>();
    let enabled = false;
    source.mockReset().mockImplementation(async ({ action }) => {
      if (action === "nativeReloadStatus")
        return { nativeReload: { running: true, changesPending: true, autoReload: false } };
      if (action === "nativeExternalSetMod") {
        await save.promise;
        enabled = true;
      }
      return {
        nativeExternal: {
          ...makeStatus("zed", { installed: true }),
          mods: [
            { id: "cursor-mode", name: "Cursor mode", summary: "Cursor mode", enabled },
            { id: "agent-tasks", name: "Ask from Zed", summary: "Ask from Zed", enabled: false },
          ],
        },
      };
    });
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <div className="@container" style={{ width }}>
          <NativeExternalDetailMods appId="zed" appName="Zed" />
        </div>
      </GTProvider>,
    );
    const button = screen.getByRole("button", { name: "Get Cursor mode" });
    await expect.element(button).toBeEnabled();
    const card = screen.container.querySelector('[data-mod-card="zed:cursor-mode"]')!;
    const sibling = screen.getByRole("button", { name: "Get Ask from Zed" });
    await Promise.all(Array.from(card.querySelectorAll("img"), (image) => image.decode()));
    const top = sibling.element().getBoundingClientRect().top;
    const center = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return [Math.round(rect.left + rect.width / 2), Math.round(rect.top + rect.height / 2)];
    };
    const start = center(button.element());

    try {
      await button.click();
      const spinner = screen.getByRole("progressbar", { name: /Cursor mode/ });
      await expect.element(spinner).toBeVisible();
      const progress = screen.getByRole("button", { name: "View progress" });
      await expect.element(progress).toBeVisible();
      expect(center(spinner.element())).toEqual(start);
      expect(openModChat).not.toHaveBeenCalled();
      await progress.click();
      expect(openModChat).toHaveBeenCalledExactlyOnceWith(
        screen.router,
        {
          environmentId: "local",
          threadId: "install",
        },
        { progressFor: "zed" },
      );
      expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
      await expect.element(sibling).toBeEnabled();
    } finally {
      save.resolve();
    }
    await expect.element(screen.getByRole("button", { name: "Manage Cursor mode" })).toBeEnabled();
    expect(screen.container.querySelector('[data-mod-card="zed:cursor-mode"]')).toBe(card);
    await expect.element(screen.getByRole("button", { name: "View chat" })).toBeVisible();
    expect(sibling.element().getBoundingClientRect().top).toBe(top);
    expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
    expect(screen.getByText("Auto-reload").query()).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Customize with a prompt" })
        .element()
        .getBoundingClientRect().top,
    ).toBeGreaterThan(top);
  },
);

it("reconciles a lost rollback reply only with the same persisted edit and unchanged mods", async () => {
  vi.clearAllMocks();
  confirm.mockResolvedValue(true);
  let committed = false;
  source.mockImplementation(async ({ action, profileEditId }) => {
    if (action === "nativeExternalRollbackEdit") {
      committed = profileEditId === "edit-1";
      throw new Error("private diagnostics");
    }
    return {
      nativeExternal: {
        ...makeStatus("zed", {
          installed: true,
          canRollbackEdit: !committed,
          enabledMods: ["agent-tasks"],
        }),
        ...(committed ? { restoredEditId: "edit-1" } : { profileEditId: "edit-1" }),
      },
    };
  });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <NativeExternalDetailMods appId="zed" appName="Zed" />
    </GTProvider>,
  );
  await screen.getByRole("button", { name: "Undo prompt edits" }).click();
  await expect.element(screen.getByText("Restored previous Zed profile files.")).toBeVisible();
  expect(
    source.mock.calls.filter(([req]) => req.action === "nativeExternalRollbackEdit"),
  ).toHaveLength(1);
  expect(recovery.runBackgroundAction).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "restore",
      appId: "zed",
      modId: "native-profile",
      retryable: false,
    }),
  );
  expect(openPromptChat).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "View restore chat" }).click();
  expect(recovery.openBackgroundAction).toHaveBeenCalledOnce();
});

const handy = {
  supported: true,
  installed: true,
  verified: true,
  source: "managed",
  running: false,
  editableWorkspace: "",
  canRollbackEdit: false,
  id: "handy",
  teamId: "UWFLB4GC25",
  appPath: "/profile/Handy.app",
  profileDir: "/profile/handy",
  version: "0.10.3",
  pinnedVersion: "0.10.3",
  enabledMods: ["spoken-formatting", "voice-snippets"],
  mods: [],
} as const;
const original = "One. New paragraph. Two. Sign off.";
const edited = "One.\n\nTwo. Sign off.";

async function editedHandyCopy(screen: Screen, from: "json" | "dictation" = "json") {
  source.mockReset().mockResolvedValue({ nativeExternal: handy });
  const input = screen.container.querySelector<HTMLInputElement>('input[type="file"]')!;
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  if (from === "json") {
    const json = JSON.stringify({
      model: "small",
      audio_secs: 4,
      load_ms: 1,
      transcribe_ms: [12],
      text: original,
    });
    await userEvent.upload(input, new File([json], "handy.json", { type: "application/json" }));
  } else {
    await screen.getByLabelText("Handy dictation").fill(original);
    expect(source).not.toHaveBeenCalled();
    await button("Edit a copy").click();
  }
  const text = screen.getByLabelText("Transcript text");
  await expect.element(text).toHaveValue(original);
  await screen.getByLabelText("Spoken phrase").fill("Sign off");
  await screen.getByLabelText("Replacement text").fill("Thanks!");
  await button("Save phrase").click();
  const select = (start: number) => {
    const field = text.element() as HTMLTextAreaElement;
    field.focus();
    field.setSelectionRange(start, field.value.length);
    document.dispatchEvent(new Event("selectionchange"));
  };
  select(0);
  await button("Format selection").click();
  await button("Apply to copy").click();
  await expect.element(text).toHaveValue(edited);
  return { text, input, button, select };
}

it("edits explicitly supplied Handy dictation on a copy without sending it to the host", async () => {
  await using screen = await render(<HandyTranscriptTools status={handy} />);
  const { text, button, select } = await editedHandyCopy(screen, "dictation");
  select(edited.indexOf("Sign"));
  await button("Expand selection").click();
  await expect.element(screen.getByText("Thanks!")).toBeVisible();
  await button("Cancel").click();
  await expect.element(text).toHaveValue(edited);
  await button("Expand selection").click();
  await button("Apply to copy").click();
  await expect.element(text).toHaveValue("One.\n\nTwo. Thanks!");
  await button("Undo").click();
  await expect.element(text).toHaveValue(edited);
  await button("Undo").click();
  await expect.element(text).toHaveValue(original);
  await button("Clear transcript").click();
  await expect.element(screen.getByLabelText("Handy dictation")).toHaveValue("");
  await expect.element(button("Choose Handy JSON")).toBeEnabled();
  for (const [request] of source.mock.calls)
    expect(request).toEqual({ action: "nativeExternalStatus", id: "handy" });
});

it("shows the saved Handy snippets and adds to them", async () => {
  const saved = [{ phrase: "my sample address", value: "42 Example Street" }];
  source.mockReset().mockImplementation(async (request: { snippets?: typeof saved }) => ({
    liveSnippets: { state: "off", snippets: request.snippets ?? saved },
  }));
  await using screen = await render(<HandyTranscriptTools status={handy} />);
  await expect.element(screen.getByText("my sample address")).toBeVisible();
  await screen.getByLabelText("Spoken phrase").fill("Sign off");
  await screen.getByLabelText("Replacement text").fill("Thanks!");
  await screen.getByRole("button", { name: "Save phrase", exact: true }).click();
  expect(source).toHaveBeenLastCalledWith({
    action: "nativeExternalHandySnippets",
    id: "handy",
    snippets: [...saved, { phrase: "Sign off", value: "Thanks!" }],
  });
});

it("drops a Handy snippet that could not be saved and keeps the typing", async () => {
  source.mockReset().mockImplementation(async (request: { snippets?: unknown }) => {
    if (request.snippets) throw new Error("disk full");
    return { liveSnippets: { state: "off", snippets: [] } };
  });
  await using screen = await render(<HandyTranscriptTools status={handy} />);
  await expect.element(screen.getByText(/Say only a saved phrase/)).toBeVisible();
  await screen.getByLabelText("Spoken phrase").fill("Sign off");
  await screen.getByLabelText("Replacement text").fill("Thanks!");
  await screen.getByRole("button", { name: "Save phrase", exact: true }).click();
  await expect.element(screen.getByText(/wasn’t saved/)).toBeVisible();
  await expect.element(screen.getByLabelText("Spoken phrase")).toHaveValue("Sign off");
  expect(screen.getByRole("button", { name: "Remove phrase" }).query()).toBeNull();
});

it("preserves Handy dictation on a failed check and invalidates a stale retry", async () => {
  source
    .mockReset()
    // Opening the panel reads the saved snippets first.
    .mockResolvedValueOnce({ liveSnippets: { state: "off", snippets: [] } })
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({ nativeExternal: handy });
  await using screen = await render(<HandyTranscriptTools status={handy} />);
  const draft = screen.getByLabelText("Handy dictation");
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  await draft.fill("  ");
  await expect.element(button("Edit a copy")).toBeDisabled();
  await draft.fill(original);
  await expect.element(button("Choose Handy JSON")).toBeDisabled();
  await button("Edit a copy").click();
  await expect.element(button("Try again")).toBeVisible();
  await expect.element(draft).toHaveValue(original);
  await draft.fill("Updated text");
  expect(button("Try again").query()).toBeNull();
  source.mockResolvedValueOnce({ nativeExternal: { ...handy, profileDir: "/other" } });
  await button("Edit a copy").click();
  await expect.element(screen.getByText(/Handy changed/)).toBeVisible();
  await expect.element(draft).toHaveValue("");
  expect(screen.getByLabelText("Transcript text").query()).toBeNull();
});

it("keeps the Handy copy, undo and phrases through failed status checks and retries the same edit", async () => {
  await using screen = await render(<HandyTranscriptTools status={handy} />);
  const { text, button, select } = await editedHandyCopy(screen);
  select(edited.indexOf("Sign"));
  await button("Expand selection").click();
  await expect.element(screen.getByText("Thanks!")).toBeVisible();
  source
    .mockResolvedValueOnce({ nativeExternal: null })
    .mockRejectedValueOnce(new Error("offline"));
  await button("Apply to copy").click();
  await expect.element(button("Try again")).toBeVisible();
  await expect.element(text).toHaveValue(edited);
  await expect.element(button("Undo")).toBeEnabled();
  await expect.element(screen.getByText("Sign off")).toBeVisible();
  await button("Try again").click();
  await button("Try again").click();
  await expect.element(text).toHaveValue("One.\n\nTwo. Thanks!");
  await button("Undo").click();
  await expect.element(text).toHaveValue(edited);
  await button("Undo").click();
  await expect.element(text).toHaveValue(original);
  for (const [request] of source.mock.calls)
    expect(request).toEqual({ action: "nativeExternalStatus", id: "handy" });
});

it("keeps Handy edits across tool toggles and discards a disabled tool’s pending preview", async () => {
  await using screen = await render(<HandyTranscriptTools status={handy} />);
  const { text, button, select } = await editedHandyCopy(screen);
  select(edited.indexOf("Sign"));
  await button("Expand selection").click();
  await expect.element(button("Apply to copy")).toBeEnabled();
  for (const tool of handy.enabledMods) {
    await screen.rerender(<HandyTranscriptTools status={{ ...handy, enabledMods: [tool] }} />);
    await expect.element(text).toHaveValue(edited);
    expect(button("Apply to copy").query()).toBeNull();
    await expect.element(button("Undo")).toBeEnabled();
  }
  await expect.element(screen.getByText("Sign off")).toBeVisible();
  await button("Undo").click();
  await expect.element(text).toHaveValue(original);
});

it("keeps Handy work on invalid replacement but clears it on a confirmed profile change", async () => {
  await using screen = await render(<HandyTranscriptTools status={handy} />);
  const { text, input, button, select } = await editedHandyCopy(screen);
  await userEvent.upload(input, new File(["{}"], "invalid.json", { type: "application/json" }));
  await expect.element(screen.getByText(/Choose a Handy transcript/)).toBeVisible();
  await expect.element(text).toHaveValue(edited);
  await expect.element(button("Undo")).toBeEnabled();
  source.mockResolvedValueOnce({ nativeExternal: { ...handy, profileDir: "/another" } });
  select(edited.indexOf("Sign"));
  await button("Expand selection").click();
  await expect.element(screen.getByText(/Handy changed/)).toBeVisible();
  expect(text.query()).toBeNull();
  expect(screen.getByText("Sign off").query()).toBeNull();
  expect(button("Try again").query()).toBeNull();
});

it("only updates Compositor after warning about incompatible projects", async () => {
  let version = "1.9.5";
  source.mockReset().mockImplementation(async (req: { action: string }) => {
    if (req.action === "nativeExternalInstall") version = "2.2.1";
    return {
      nativeExternal: {
        ...makeStatus("zed", { installed: true }),
        id: "compositor",
        version,
        pinnedVersion: "2.2.1",
        mods: [],
        editableWorkspace: "",
      },
    };
  });
  confirm.mockReset().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <NativeExternalDetailMods appId="compositor" appName="Compositor" />
    </GTProvider>,
  );
  const button = screen.getByRole("button", { name: "Update to 2.2.1" });
  await button.click();
  expect(confirm).toHaveBeenCalledWith(
    expect.stringContaining("1.9.5 cannot open projects saved in 2.2.1"),
    expect.anything(),
  );
  expect(version).toBe("1.9.5");
  await button.click();
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("Compositor updated to 2.2.1.");
  expect(source).toHaveBeenCalledWith({
    action: "nativeExternalInstall",
    id: "compositor",
    consented: true,
  });
  await expect.element(button).not.toBeInTheDocument();
});

it("explains a failed update and refreshes Compositor after a late failure", async () => {
  let version = "1.9.5";
  let attempts = 0;
  source.mockReset().mockImplementation(async (req: { action: string }) => {
    if (req.action === "nativeExternalInstall") {
      if (++attempts === 1)
        throw new Error("Can't reach the download address. Check your connection and try again.");
      if (attempts === 2)
        throw new Error("Compositor needs 40 MB of free disk space. Free up space and try again.");
      version = "2.2.1";
      throw new Error("profile failed");
    }
    return {
      nativeExternal: {
        ...makeStatus("zed", { installed: true }),
        id: "compositor",
        version,
        pinnedVersion: "2.2.1",
        mods: [],
        editableWorkspace: "",
      },
    };
  });
  function Version() {
    return <div>Installed {useLibrary().library.installed.compositor?.version}</div>;
  }
  confirm.mockReset().mockResolvedValue(true);
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <Version />
      <NativeExternalDetailMods appId="compositor" appName="Compositor" />
    </GTProvider>,
  );
  const button = screen.getByRole("button", { name: "Update to 2.2.1" });
  await button.click();
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("Could not download Compositor. Check your connection and try again.");
  await expect.element(screen.getByText("Installed 1.9.5")).toBeInTheDocument();
  await button.click();
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("Compositor needs 40 MB of free disk space. Free up space and try again.");
  await button.click();
  await expect.element(button).not.toBeInTheDocument();
  await expect.element(screen.getByText("Installed 2.2.1")).toBeInTheDocument();
});
