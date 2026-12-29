import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  answerRpc,
  installFakeEnvironment,
  projectionOf,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";

// Keep the real router and subscription runtime, with an in-process environment.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

async function openLink(threadId: ThreadId) {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1360, 850);
  const path = `/${ENVIRONMENT_ID}/${threadId}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  return { router, path };
}

it("leaves a missing link even on a cold start with no other threads or drafts", async () => {
  using _environment = installFakeEnvironment([], { useScratchProject: true });
  const fetch = globalThis.fetch;
  using _snapshot = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.includes("/threads/absent/bounded")) return fetch(input, init);
    return Promise.resolve(
      Response.json(
        {
          _tag: "EnvironmentResourceNotFoundError",
          code: "not_found",
          reason: "thread_not_found",
          traceId: "absent",
        },
        { status: 404 },
      ),
    );
  });
  using _socket = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeThread, () =>
    Stream.fail(new Error("Connection interrupted")),
  );
  const { router, path } = await openLink(ThreadId.make("absent"));
  // AppRoot owns the router.
  await using screen = await render(<AppRoot router={router} />, { router: false });
  await expect
    .element(screen.getByRole("heading", { name: "My Apps", exact: true }), { timeout: 3000 })
    .toBeVisible();
  await screen.getByRole("button", { name: "Apps & Mods", exact: true }).click();
  await expect
    .element(screen.getByRole("button", { name: "Apps & Mods", exact: true }))
    .toHaveAttribute("aria-current", "page");
  await expect.element(screen.getByRole("searchbox")).toBeVisible();
  expect(router.state.location.pathname).not.toBe(path);
});

it("shows an older thread's failure through a pending retry, then opens the recovered history", async () => {
  const thread = { ...threadWithHistory("older-retry", 1), olderSettled: true as const };
  using _environment = installFakeEnvironment([thread]);
  using _family = answerRpc(ORCHESTRATION_V2_WS_METHODS.getThreadFamily, () => Effect.never);
  // The socket-only attempt falls back to HTTP before a socket failure reaches the view.
  const retry = Promise.withResolvers<void>();
  const recovery = Promise.withResolvers<void>();
  let attempts = 0;
  using _detail = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeThread, () => {
    if (++attempts <= 2) return Stream.fail(new Error("Connection interrupted"));
    retry.resolve();
    return Stream.unwrap(
      Effect.promise(() => recovery.promise).pipe(
        Effect.as(
          Stream.concat(
            Stream.make(
              { kind: "snapshot", snapshotSequence: 1, projection: projectionOf(thread) },
              { kind: "synchronized" },
            ),
            Stream.never,
          ),
        ),
      ),
    );
  });
  const { router, path } = await openLink(thread.id);
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await retry.promise;
  await expect.element(screen.getByRole("button", { name: "My Apps", exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Apps & Mods", exact: true }))
    .toBeVisible();
  const failure = screen.getByText("Could not load this thread");
  await expect.element(failure, { timeout: 3000 }).toBeVisible();
  await expect.element(screen.getByText("Could not synchronize the thread.")).toBeVisible();
  expect(router.state.location.pathname).toBe(path);
  recovery.resolve();
  await expect.element(screen.getByText("older-retry: question 0")).toBeVisible();
  await expect.element(failure).not.toBeInTheDocument();
});

it("keeps the parent composer usable when an unlisted side thread fails to load", async () => {
  const parent = threadWithHistory("parent-ready", 1);
  using _environment = installFakeEnvironment([parent]);
  await page.viewport(1360, 850);
  const { router } = await openLink(parent.id);
  await using screen = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const editor = screen.getByRole("textbox", { name: `Message ${parent.title}`, exact: true });
  await expect.element(editor).toBeVisible();
  using _detail = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeThread, () =>
    Stream.fail(new Error("Connection interrupted")),
  );
  const parentRef = scopeThreadRef(ENVIRONMENT_ID, parent.id);
  await act(() => useRightPanelStore.getState().openThread(parentRef, ThreadId.make("side-fail")));
  const pane = screen.getByTestId("side-thread-pane");
  await expect
    .element(pane.getByText("Could not load this thread"), { timeout: 3000 })
    .toBeVisible();
  await userEvent.click(editor);
  await userEvent.keyboard("still here");
  await expect.element(editor).toHaveTextContent("still here");
});
