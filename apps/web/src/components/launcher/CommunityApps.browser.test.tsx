import { ReviewMod, CommunityMods } from "./CommunityMods";
import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { ConfirmDialogHost } from "../ConfirmDialogHost";
import { TooltipProvider } from "../ui/tooltip";
import { GitHubGet, AppListingPane } from "./CommunityApps";
import { LauncherHome } from "./LauncherHome";
import { useAdaptationHost } from "./useAdaptationHost";
import { closeEditor } from "./library";
import icon from "./icons/figcraft.png";
import first from "./gallery/figcraft-1.webp";
import second from "./gallery/figcraft-2.webp";

const { source, nav } = vi.hoisted(() => ({ source: vi.fn(), nav: vi.fn() }));
vi.mock("./useAdaptationHost", () => ({ useAdaptationHost: vi.fn() }));
vi.mock("./useSourceChat", () => ({ useSourceChat: () => vi.fn() }));
vi.mock("./sourceClient", async (original) => ({
  ...(await original<typeof import("./sourceClient")>()),
  source,
  hasSource: true,
  hasT3: false,
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => nav,
}));
const listing = {
  name: "Studio",
  description: "Sketch layouts, refine typography and export your designs locally.",
  icon,
  tiles: [first, second],
  recipe: "output: public",
  repo: "example/studio",
  revision: "a".repeat(40),
  id: "studio",
  stars: 123,
};
function setup() {
  source.mockReset().mockImplementation(async ({ action }) => {
    if (action === "communityList") return { listings: [listing] };
    if (action === "communityPreview") return { listing, proposalDigest: "b".repeat(64) };
    if (action === "communityPublish")
      return { submission: { repo: listing.repo, status: "pending" } };
    if (action === "githubImport")
      return { id: "studio", workspace: "/local/studio", prompt: "Build the local app." };
    return { apps: [] };
  });
  const account = {
    instanceId: "claude",
    driver: "claudeAgent",
    displayName: "Claude",
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated", profileId: "test" },
    models: [{ slug: "claude-sonnet-5-5", name: "Sonnet", isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
  };
  const config = {
    providers: [account],
    settings: {
      providerInstances: { claude: { driver: account.driver, enabled: true, config: {} } },
      projectSettingsOverrides: {},
    },
  };
  const start = vi.fn(async () => ({ _tag: "Success" }));
  vi.mocked(useAdaptationHost).mockReturnValue({
    localId: "local",
    platform: "darwin",
    config,
    currentConfig: () => config,
    start,
    local: {
      ready: true,
      open: async (_: unknown, create: (ref: unknown) => Promise<unknown>) => {
        await create({ environmentId: "local", projectId: "project" });
        return { ok: true };
      },
    },
  } as unknown as ReturnType<typeof useAdaptationHost>);
  return start;
}
function Store() {
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <div className="h-screen bg-background text-foreground">
          <LauncherHome initialPage="store" entries={[]} onOpenApp={vi.fn()} onOpenMods={vi.fn()} />
        </div>
      </TooltipProvider>
    </GTProvider>
  );
}
it("imports a public URL with the selected connected agent after checking the host", async () => {
  const start = setup();
  await page.viewport(1120, 780);
  await using screen = await render(<Store />);
  try {
    await screen.getByRole("button", { name: "Import from GitHub" }).click();
    const url = page.getByRole("textbox", { name: "GitHub repository URL" });
    await url.fill("https://github.com.example.org/owner/app");
    const submit = page.getByRole("button", { name: "Import", exact: true });
    await expect.element(submit).toBeDisabled();
    await url.fill("https://github.com/example/studio");
    await expect.element(submit).toBeEnabled();
    await submit.click();
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(source).toHaveBeenCalledWith({ action: "githubImport", repo: "example/studio" });
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          runtimeMode: "approval-required",
          message: expect.objectContaining({ text: "Build the local app." }),
        }),
      }),
    );
  } finally {
    closeEditor("local:studio");
  }
});
it("installs the reviewed revision from Community", async () => {
  setup();
  await using screen = await render(<Store />);
  try {
    const section = screen.getByRole("region", { name: "Community apps" });
    await section.getByRole("button", { name: "Get", exact: true }).click();
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await vi.waitFor(() =>
      expect(source).toHaveBeenCalledWith({
        action: "githubImport",
        repo: listing.repo,
        revision: listing.revision,
      }),
    );
  } finally {
    closeEditor("local:studio");
  }
});
it("submits only on explicit confirmation and shows pending review", async () => {
  setup();
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <AppListingPane id="studio" close={vi.fn()} />
    </GTProvider>,
  );
  await expect.element(screen.getByRole("region", { name: "Store listing" })).toBeVisible();
  expect(screen.getByRole("textbox").query()).toBeNull();
  const submit = page.getByRole("button", { name: "Publish draft" });
  await expect.element(submit).toBeEnabled();
  expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "communityPublish" }));
  await submit.click();
  await expect.element(page.getByText("Submitted for review")).toBeVisible();
});

it("requires review of the selected change and shows a blocked submission", async () => {
  const modDraft = {
    mod: {
      app: "figcraft",
      base: listing.revision,
      patch: "- Show all panels\n+ Show selected panel",
    },
    listing: {
      title: "Focus mode",
      summary: "Keep the current panel in view.",
      screenshots: listing.tiles,
      extras: { icon: "🎯" },
    },
  };
  source
    .mockReset()
    .mockResolvedValueOnce({ modDraft, proposalDigest: "a".repeat(64) })
    .mockResolvedValueOnce({
      receipt: { id: "one", status: "blocked", reason: "Remove private content." },
    });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ReviewMod id="figcraft" workspace="/local/studio" />
    </GTProvider>,
  );
  await expect.element(screen.getByRole("region", { name: "Store listing" })).toBeVisible();
  expect(screen.getByRole("textbox").query()).toBeNull();
  const submit = page.getByRole("button", { name: "Submit for review" });
  await expect.element(submit).toBeEnabled();
  expect(source).toHaveBeenCalledTimes(1);
  expect(page.getByRole("button", { name: "Share with team" }).query()).toBeNull();
  await submit.click();
  expect(source).toHaveBeenLastCalledWith({
    action: "modSubmit",
    id: "figcraft",
    workspace: "/local/studio",
    reviewedDigest: "a".repeat(64),
  });
  await expect.element(page.getByText(/Remove private content/)).toBeVisible();
  await expect.element(submit).not.toBeInTheDocument();
  source.mockRejectedValueOnce(new Error("Listing unavailable"));
  await screen.rerender(
    <GTProvider translations={{ en: {} }} locale="en">
      <ReviewMod id="figcraft" workspace="/local/other" />
    </GTProvider>,
  );
  await expect.element(screen.getByText("Listing unavailable")).toBeVisible();
  await expect.element(screen.getByText("Focus mode")).not.toBeInTheDocument();
  await expect.element(screen.getByText(/Remove private content/)).not.toBeInTheDocument();
  await expect.element(submit).not.toBeInTheDocument();
});

it("withdraws the displayed Store receipt only after confirmation and allows fresh review", async () => {
  const digest = "d".repeat(64);
  source
    .mockReset()
    .mockResolvedValueOnce({
      modDraft: {
        mod: { app: "figcraft", base: listing.revision, patch: "+ Show selected panel" },
        listing: {
          title: "Focus mode",
          summary: "Keep the current panel in view.",
          screenshots: listing.tiles,
          extras: { icon: "🎯" },
        },
      },
      proposalDigest: digest,
      receipt: { id: "one", status: "approved", repo: listing.repo, revision: listing.revision },
    })
    .mockResolvedValueOnce({ receipt: { id: "one", status: "withdrawn" } })
    .mockResolvedValueOnce({ receipt: { id: "two", status: "pending" } });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ReviewMod id="figcraft" workspace="/local/studio" />
      <ConfirmDialogHost />
    </GTProvider>,
  );
  const withdraw = screen.getByRole("button", { name: "Withdraw" });
  await expect.element(screen.getByText("Published")).toBeVisible();
  await withdraw.click();
  await expect.element(page.getByText(/GitHub repository will stay public/)).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  expect(source).toHaveBeenCalledTimes(1);
  await withdraw.click();
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect.element(screen.getByText("Withdrawn")).toBeVisible();
  expect(source).toHaveBeenLastCalledWith({
    action: "modWithdraw",
    reviewedDigest: digest,
    receiptId: "one",
  });
  await expect.element(screen.getByRole("link")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Submit for review" }).click();
  await expect.element(screen.getByText("Submitted for review")).toBeVisible();
  await expect.element(withdraw).toBeEnabled();
});

it("keeps local drafts private until approval and a separate explicit GitHub action", async () => {
  source
    .mockReset()
    .mockResolvedValueOnce({
      listing: { ...listing, repo: undefined, revision: undefined },
      proposalDigest: "c".repeat(64),
    })
    .mockResolvedValueOnce({ receipt: { id: "one", status: "pending" } })
    .mockResolvedValueOnce({ receipt: { id: "one", status: "approved" } })
    .mockResolvedValueOnce({ submission: { repo: "example/studio", status: "pending" } });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <AppListingPane id="studio" close={vi.fn()} />
    </GTProvider>,
  );
  await screen.getByRole("button", { name: "Publish draft" }).click();
  expect(source).toHaveBeenLastCalledWith({
    id: "studio",
    action: "communityDraft",
    reviewedDigest: "c".repeat(64),
  });
  await screen.getByRole("button", { name: "Check review status" }).click();
  expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "communityPublish" }));
  await screen.getByRole("button", { name: "Create public GitHub repo" }).click();
  expect(source).toHaveBeenLastCalledWith(expect.objectContaining({ action: "communityPublish" }));
});

it("gets a catalog repository with the connected agent without asking for a URL", async () => {
  const start = setup();
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <GitHubGet repo="example/studio" name="Studio" />
    </GTProvider>,
  );
  try {
    await screen.getByRole("button", { name: "Get", exact: true }).click();
    await expect.element(page.getByText("example/studio", { exact: true })).toBeVisible();
    expect(page.getByRole("textbox").query()).toBeNull();
    await expect.element(page.getByText("Claude", { exact: true }).first()).toBeVisible();
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(source).toHaveBeenCalledWith({ action: "githubImport", repo: "example/studio" });
  } finally {
    closeEditor("local:studio");
  }
});

it("offers the catalog repository from the Store detail without opening the hosted site", async () => {
  const start = setup();
  await using screen = await render(<Store />);
  await screen
    .getByRole("button", { name: /^drawDB / })
    .first()
    .click();
  await expect.element(screen.getByText("Hosted app")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Get", exact: true }).click();
  await expect.element(page.getByText("drawdb-io/drawdb", { exact: true })).toBeVisible();
  expect(page.getByRole("textbox", { name: "GitHub repository URL" }).query()).toBeNull();
  expect(source).not.toHaveBeenCalledWith(expect.objectContaining({ action: "githubImport" }));
  try {
    await page.getByRole("button", { name: "Import", exact: true }).click();
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(source).toHaveBeenCalledWith({ action: "githubImport", repo: "drawdb-io/drawdb" });
  } finally {
    closeEditor("local:studio");
  }
});

it("requires a separate public action for approved mods and links the pinned source", async () => {
  const modDraft = {
    mod: { app: "figcraft", base: listing.revision, patch: "-old\n+new" },
    listing: {
      title: "Focus mode",
      summary: "Focus on the selected panel.",
      extras: { icon: "🎯" },
      screenshots: listing.tiles,
    },
  };
  const receipt = { id: "review", status: "approved" };
  const digest = "f".repeat(64);
  const github = { repo: "designer/focus", revision: listing.revision };
  source
    .mockReset()
    .mockResolvedValueOnce({ modDraft, proposalDigest: digest, receipt })
    .mockResolvedValueOnce({ receipt: { ...receipt, ...github } });
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <ReviewMod id="figcraft" workspace="/saved" />
    </GTProvider>,
  );
  const publish = page.getByRole("button", { name: "Publish on GitHub" });
  await expect.element(publish).toBeEnabled();
  expect(source).toHaveBeenCalledTimes(1);
  await expect.element(page.getByText(/screenshots public on GitHub/)).toBeVisible();
  await publish.click();
  expect(source).toHaveBeenLastCalledWith({
    action: "modPublish",
    id: "figcraft",
    workspace: "/saved",
    reviewedDigest: digest,
  });
  const link = page.getByRole("link", { name: /View source on GitHub/ });
  const url = "https://github.com/designer/focus/tree/" + listing.revision;
  await expect.element(link).toHaveAttribute("href", url);
  await expect.element(publish).not.toBeInTheDocument();
  source.mockResolvedValueOnce({
    publicMods: [
      { ...modDraft, digest, ...github },
      { ...modDraft, digest: "unlinked" },
    ],
  });
  await screen.rerender(
    <GTProvider translations={{ en: {} }} locale="en">
      <CommunityMods query="" />
    </GTProvider>,
  );
  await expect.element(page.getByRole("button", { name: "Download mod" })).toBeVisible();
  await expect.element(link).toHaveAttribute("href", url);
  expect(page.getByRole("article").all()).toHaveLength(1);
});
