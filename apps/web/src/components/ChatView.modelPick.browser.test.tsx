import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { readThemePreference, setTheme } from "~/hooks/useTheme";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  CODEX_PROVIDER,
  CLAUDE_PROVIDER,
  dispatchedCommands,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

// Its own file: the app's shell subscription outlives a test, and it must list this thread.
it("a model picked for an existing thread reaches the server before any message is sent", async ({
  onTestFinished,
}) => {
  await page.viewport(1280, 800);
  // Browser suites can share a saved theme. Only the default theme follows model changes.
  const previousTheme = readThemePreference();
  setTheme("agent-native");
  onTestFinished(() => {
    setTheme(previousTheme);
  });
  const stored = {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-6.2-sol",
    options: [{ id: "reasoningEffort", value: "high" }],
  };
  const thread = { ...threadWithHistory("thread-model-pick", 1), modelSelection: stored };
  const aliasThread = {
    ...threadWithHistory("thread-model-alias", 1),
    modelSelection: { ...stored, model: "gpt-5-codex" },
  };
  using _environment = installFakeEnvironment([thread, aliasThread], {
    acceptCommands: true,
    providers: [
      {
        ...CODEX_PROVIDER,
        models: [
          ...CODEX_PROVIDER.models,
          { slug: "gpt-6.1-terra", name: "GPT-6.1 Terra", isCustom: false, capabilities: null },
          { slug: "gpt-6-luna", name: "GPT-6 Luna", isCustom: false, capabilities: null },
          {
            slug: "gpt-6.2-astra",
            name: "GPT-6.2 Astra",
            isLegacy: true,
            isCustom: false,
            capabilities: null,
          },
          ...CLAUDE_PROVIDER.models,
        ],
      },
      CLAUDE_PROVIDER,
    ],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText("Answer 0 for thread-model-pick.")).toBeVisible();

  const modelSets = () =>
    dispatchedCommands().filter((command) => command.type === "thread.model-selection.set");

  await page.getByRole("button", { name: "GPT-6.2 Sol", exact: true }).click();
  await expect.element(page.getByRole("option", { name: /Terra/ })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /Luna/ })).toBeVisible();
  const oldAstra = page.getByRole("option", { name: /6\.2 Astra/ });
  await expect.element(oldAstra).not.toBeInTheDocument();
  await page.getByText("Show more", { exact: true }).click();
  await expect.element(oldAstra).toBeVisible();
  await page.getByText("Show less", { exact: true }).click();
  await expect.element(oldAstra).not.toBeInTheDocument();
  await page.getByRole("option", { name: /GPT-6\.3/ }).click();
  await vi.waitFor(() =>
    expect(modelSets()).toEqual([
      expect.objectContaining({
        threadId: thread.id,
        modelSelection: { instanceId: "codex", model: "gpt-6.3-astra" },
      }),
    ]),
  );

  // A model switch within one connection must keep the same composer and its draft.
  const editor = page.getByRole("textbox", { name: `Message ${thread.title}`, exact: true });
  await userEvent.keyboard("{Escape}");
  await userEvent.click(editor);
  await userEvent.keyboard("Keep this draft");
  const original = editor.element();
  const column = original.closest("[data-chat-column]");
  expect(column?.getAttribute("data-sidebar-style")).toBe("chatgpt");
  await page.getByRole("button", { name: "GPT-6.3 Astra", exact: true }).click();
  await page
    .getByRole("option", { name: /Opus 5\.5/ })
    .first()
    .click();
  await vi.waitFor(() => expect(column?.getAttribute("data-sidebar-style")).toBe("claude"));
  expect(modelSets().at(-1)?.modelSelection.instanceId).toBe("codex");
  expect(editor.element()).toBe(original);
  await expect.element(editor).toHaveTextContent("Keep this draft");

  // An old thread still opens under its original alias without advertising it for new turns.
  await userEvent.keyboard("{Escape}");
  await router.navigate({ href: `/${ENVIRONMENT_ID}/${aliasThread.id}` });
  await expect.element(page.getByText("Answer 0 for thread-model-alias.")).toBeVisible();
  expect(modelSets().every((command) => command.threadId !== aliasThread.id)).toBe(true);

  const draftId = DraftId.make("model-style-draft");
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
    threadId: ThreadId.make("model-style-new"),
  });
  drafts.setModelSelection(draftId, stored);
  await router.navigate({ to: "/draft/$draftId", params: { draftId } });
  const heading = page.getByRole("heading", { name: "What can I help with?" });
  await expect.element(heading).toHaveAttribute("data-draft-style", "chatgpt");
  const stack = heading.element().closest("[data-chat-composer-stack]");
  expect(stack).toBeTruthy();
  expect(stack?.textContent).not.toMatch(/Current checkout|Select ref/);
  await page.getByRole("button", { name: "GPT-6.2 Sol", exact: true }).click();
  await page
    .getByRole("option", { name: /Opus 5\.5/ })
    .first()
    .click();
  await expect.element(heading).toHaveAttribute("data-draft-style", "claude");
  await userEvent.keyboard("{Escape}");
});
