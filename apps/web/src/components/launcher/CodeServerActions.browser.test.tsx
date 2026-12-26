import "../../index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { CodeServerActions } from "./CodeServerActions";
import { source } from "./sourceClient";

vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  readPrimaryEnvironmentId: () => "local",
}));

const mocks = vi.hoisted(() => {
  let next = 0;
  return { toast: vi.fn(() => "toast-" + ++next), close: vi.fn() };
});
vi.mock("../ui/toast", () => ({ toastManager: { add: mocks.toast, close: mocks.close } }));
vi.mock("./sourceClient", () => ({ source: vi.fn() }));

it("reports why a folder pick was rejected as a clean toast, never inside the header", async () => {
  const reason = "Choose a specific project folder instead of your home or system directory.";
  const host = document.createElement("div");
  document.body.append(host);
  const onReload = vi.fn();
  const pick = vi
    .fn<() => Promise<Awaited<ReturnType<typeof source>>>>()
    .mockRejectedValueOnce(
      new Error(
        `Error invoking remote method 'desktop:launcher-source': LauncherPackageError: ${reason}`,
      ),
    )
    .mockResolvedValueOnce({ cancelled: false, path: "/work/repo" });
  vi.mocked(source).mockImplementation(async (request) =>
    request.action === "codeServerStatus" ? {} : pick(),
  );
  await using _screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <CodeServerActions actionsHost={host} visible onReload={onReload} />
    </GTProvider>,
  );
  const button = () => page.getByRole("button", { name: /Open folder|Folder:/ });
  await expect
    .element(page.getByRole("button", { name: "Open folder", exact: true }))
    .toBeVisible();
  await button().click();
  await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalledOnce());
  const [toast] = mocks.toast.mock.calls[0] as unknown as [{ type: string; title: string }];
  expect(toast.type).toBe("error");
  expect(toast.title).toBe(reason);
  expect(toast.title).not.toContain("Error invoking remote method");
  expect(toast.title).not.toContain("LauncherPackageError:");
  // Nothing is added to the clipped header actions row.
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(onReload).not.toHaveBeenCalled();
  await button().click();
  await vi.waitFor(() => expect(onReload).toHaveBeenCalledOnce());
  await expect
    .element(page.getByRole("button", { name: "Folder: repo", exact: true }))
    .toBeVisible();
  expect(mocks.toast).toHaveBeenCalledOnce();
  host.remove();
});

it("keeps one rejection toast and dismisses it when the next pick starts", async () => {
  vi.clearAllMocks();
  const host = document.createElement("div");
  document.body.append(host);
  const pick = vi
    .fn<() => Promise<Awaited<ReturnType<typeof source>>>>()
    .mockRejectedValueOnce(new Error("Choose a project folder, not a file."))
    .mockRejectedValueOnce(new Error("Choose a project folder, not a file."))
    .mockResolvedValueOnce({ cancelled: false, path: "/work/repo" });
  vi.mocked(source).mockImplementation(async (request) =>
    request.action === "codeServerStatus" ? {} : pick(),
  );
  await using _screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <CodeServerActions actionsHost={host} visible onReload={vi.fn()} />
    </GTProvider>,
  );
  const button = () => page.getByRole("button", { name: /Open folder|Folder:/ });
  await button().click();
  await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1));
  expect(mocks.close).not.toHaveBeenCalled();
  // A second rejection replaces the first toast instead of stacking a duplicate.
  await button().click();
  await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(2));
  expect(mocks.close).toHaveBeenCalledWith(mocks.toast.mock.results[0]?.value);
  // A good pick clears the stale rejection as soon as it starts.
  await button().click();
  await vi.waitFor(() =>
    expect(mocks.close).toHaveBeenCalledWith(mocks.toast.mock.results[1]?.value),
  );
  expect(mocks.toast).toHaveBeenCalledTimes(2);
  host.remove();
});

it("opens a removable selection in Agents and only sends to the chosen recipient on confirmation", async () => {
  const { registerWorkspaceAppAssistantMentions } = await import("@agent-native/shell");
  const { EnvironmentId } = await import("@t3tools/contracts/baseSchemas");
  const { ProviderInstanceId } = await import("@t3tools/contracts/providerInstance");
  const id = EnvironmentId.make("local");
  const deliver = vi.fn(
    async (
      _app: string,
      _key: string,
      mention: { response?: { send: (text: string) => void } },
    ) => {
      mention.response?.send("Use a guard before division.");
      return true;
    },
  );
  const unregister = registerWorkspaceAppAssistantMentions({
    environmentId: id,
    assistants: [],
    editorRecipients: [
      { name: "Codex", handle: "first", editorProvider: ProviderInstanceId.make("codex") },
      { name: "Claude", handle: "second", editorProvider: ProviderInstanceId.make("claudeAgent") },
    ],
    deliver,
  });
  let emit: ((event: { id: string; action: string; selection: string }) => void) | undefined;
  vi.stubGlobal("launcherPackages", {
    onLocalWebSelection: (fn: typeof emit) => {
      emit = fn;
      return () => {
        emit = undefined;
      };
    },
  });
  vi.mocked(source).mockResolvedValue({ path: "/work/atlas" });
  try {
    await using screen = await render(
      <GTProvider translations={{ en: {} }} locale="en">
        <CodeServerActions actionsHost={null} visible modern onReload={vi.fn()} />
      </GTProvider>,
    );
    const setColors = (background: string, foreground: string, dark: boolean) =>
      emit?.({
        id: "code-server",
        action: "theme",
        selection: JSON.stringify({ background, foreground, dark }),
      });
    setColors("#172233", "#e3e8ed", true);
    expect(screen.container.querySelector("[data-code-agents]")).toBeNull();
    const open = () =>
      emit?.({
        id: "code-server",
        action: "inline",
        selection: JSON.stringify({
          location: "route.ts:2-3",
          question: "Check this",
          code: "  if (!n)\n    return;",
        }),
      });
    open();
    await expect.element(screen.getByText("@route.ts:2-3")).toBeVisible();
    await screen.getByRole("button", { name: "Remove" }).click();
    expect(screen.container.textContent).not.toContain("return;");
    await screen.getByRole("button", { name: "Close" }).click();
    expect(deliver).not.toHaveBeenCalled();
    open();
    await screen.getByRole("button", { name: "Agents" }).click();
    const panel = screen.container.querySelector("[data-code-agents]")!;
    expect(panel.getAttribute("data-code-mode")).toBe("agents");
    expect(panel.getAttribute("data-provider")).toBe("codex");
    const composer = panel.querySelector('[data-slot="composer-host"]')!;
    expect(getComputedStyle(panel).backgroundColor).toBe("rgb(23, 34, 51)");
    expect(getComputedStyle(composer).borderRadius).toBe("24px");
    await screen.getByRole("button", { name: /Claude/ }).click();
    expect(panel.getAttribute("data-provider")).toBe("claudeAgent");
    expect(getComputedStyle(panel).backgroundColor).toBe("rgb(23, 34, 51)");
    expect(getComputedStyle(composer).borderRadius).toBe("16px");
    const outline = () => getComputedStyle(composer, "::after");
    const border = outline().borderColor;
    panel.querySelector("textarea")!.focus();
    expect(outline().borderColor).toBe(border);
    expect(outline().borderWidth).toBe("1px");
    setColors("#f8fafb", "#202123", false);
    await vi.waitFor(() =>
      expect(getComputedStyle(panel).backgroundColor).toBe("rgb(248, 250, 251)"),
    );
    expect(getComputedStyle(composer).backgroundColor).toBe("rgb(255, 255, 255)");
    setColors("url(https://example.com)", "#ffffff", true);
    expect(getComputedStyle(panel).backgroundColor).toBe("rgb(248, 250, 251)");
    await vi.waitFor(() =>
      expect(panel.querySelectorAll("pre span[style]").length).toBeGreaterThan(1),
    );
    await screen.getByRole("button", { name: "IDE" }).click();
    expect(panel.getAttribute("data-code-mode")).toBe("ide");
    await screen.getByRole("button", { name: "Agents" }).click();
    await screen.getByRole("textbox", { name: "New chat" }).fill("Review");
    await screen.getByRole("button", { name: "Send" }).click();
    await vi.waitFor(() =>
      expect(deliver).toHaveBeenCalledExactlyOnceWith(
        "code-server",
        "editor:code-server",
        expect.objectContaining({
          handle: "second",
          prompt: expect.stringContaining(
            "Review\n\nroute.ts:2-3\n```\n  if (!n)\n    return;\n```",
          ),
        }),
      ),
    );
    await expect.element(screen.getByText("Use a guard before division.")).toBeVisible();
    expect(panel.querySelector("pre")?.textContent).toContain("return;");
    await screen.getByRole("button", { name: /Codex/ }).click();
    expect(panel.querySelector("pre")).toBeNull();
    expect(panel.textContent).not.toContain("Use a guard before division.");
  } finally {
    unregister();
    vi.unstubAllGlobals();
  }
});

it.each([
  ["Claude", "claudeAgent"],
  ["ChatGPT", "codex"],
])(
  "routes a %s comment without Modern Workbench and returns only an explicit proposal",
  async (provider, driver) => {
    const { registerWorkspaceAppAssistantMentions } = await import("@agent-native/shell");
    const { EnvironmentId } = await import("@t3tools/contracts/baseSchemas");
    const { ProviderInstanceId } = await import("@t3tools/contracts/providerInstance");
    const deliver = vi.fn(
      async (
        _app: string,
        _key: string,
        mention: { response?: { send: (text: string) => void } },
      ) => {
        mention.response?.send("```ts\n  return 0;\n```");
        return true;
      },
    );
    const unregister = registerWorkspaceAppAssistantMentions({
      environmentId: EnvironmentId.make("local"),
      assistants: [],
      editorRecipients: ["codex", "claudeAgent"].map((kind) => ({
        name: kind === "codex" ? "Codex" : "Claude",
        handle: "editor-" + kind.toLowerCase(),
        editorProvider: ProviderInstanceId.make(kind),
      })),
      deliver,
    });
    let emit: ((event: { id: string; action: string; selection: string }) => void) | undefined;
    vi.stubGlobal("launcherPackages", {
      onLocalWebSelection: (fn: typeof emit) => {
        emit = fn;
        return () => {
          emit = undefined;
        };
      },
    });
    vi.mocked(source).mockClear().mockResolvedValue({ path: "/work/atlas" });
    let requestId = "550e8400-e29b-41d4-a716-446655440000";
    const open = () =>
      emit?.({
        id: "code-server",
        action: "route-comment",
        selection: JSON.stringify({
          requestId,
          provider,
          location: "price.ts:3-4",
          code: "// @" + provider + " Clamp totals\nreturn price;",
          question: "Clamp totals",
        }),
      });
    try {
      await using screen = await render(
        <GTProvider translations={{ en: {} }} locale="en">
          <CodeServerActions actionsHost={null} visible onReload={vi.fn()} />
        </GTProvider>,
      );
      open();
      await expect.element(screen.getByText("@price.ts:3-4")).toBeVisible();
      expect(screen.container.querySelector("aside")?.dataset.provider).toBe(driver);
      expect(deliver).not.toHaveBeenCalled();
      await screen.getByRole("button", { name: "Close" }).click();
      expect(source).toHaveBeenCalledWith({
        action: "codeServerReview",
        requestId,
        reviewedPatch: "",
      });
      expect(deliver).not.toHaveBeenCalled();
      requestId = "550e8400-e29b-41d4-a716-446655440001";
      open();
      await expect.element(screen.getByText("@price.ts:3-4")).toBeVisible();
      await vi.waitFor(() =>
        expect(screen.container.querySelector("aside pre span")).not.toBeNull(),
      );
      await screen.getByRole("button", { name: "Send" }).click();
      expect(deliver).toHaveBeenCalledOnce();
      await vi.waitFor(() =>
        expect(source).toHaveBeenCalledWith({
          action: "codeServerReview",
          requestId,
          reviewedPatch: "  return 0;",
        }),
      );
      expect(deliver).toHaveBeenCalledExactlyOnceWith(
        "code-server",
        "editor:code-server",
        expect.objectContaining({
          editorProvider: driver,
          prompt: expect.stringContaining("Clamp totals\n\nprice.ts:3-4"),
        }),
      );
    } finally {
      unregister();
      vi.unstubAllGlobals();
    }
  },
);
