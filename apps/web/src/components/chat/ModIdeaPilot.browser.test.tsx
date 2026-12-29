import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ModIdeaPilot } from "./ModIdeaPilot";
import "~/index.css";

const state = vi.hoisted(() => ({
  offer: null as { appId: string; appName: string } | null,
  queried: [] as unknown[],
  sent: [] as unknown[],
}));

vi.mock(import("../../state/query"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentQuery: ((atom: unknown) => {
    state.queried.push(atom);
    return { data: atom === null ? null : state.offer };
  }) as never,
}));

vi.mock(import("../../state/use-atom-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAtomCommand: (() => async (value: unknown) => {
    state.sent.push(value);
    return AsyncResult.success({ sent: true });
  }) as never,
}));

const environmentId = EnvironmentId.make("environment:local");
const threadId = ThreadId.make("thread:1");
const runId = RunId.make("run:1");

function reset() {
  localStorage.clear();
  state.offer = { appId: "photocraft", appName: "PhotoCraft" };
  state.queried = [];
  state.sent = [];
}

async function mount(props: { runId?: RunId | null; feedbackMode?: "off" | "on-request" } = {}) {
  const container = document.createElement("div");
  container.style.width = "420px";

  return render(
    <ModIdeaPilot
      environmentId={environmentId}
      threadId={threadId}
      runId={props.runId === undefined ? runId : props.runId}
      feedbackMode={props.feedbackMode ?? "on-request"}
    />,
    { container },
  );
}

it("renders nothing without a server offer, with feedback off, or while a run works", async () => {
  reset();
  state.offer = null;
  {
    await using screen = await mount();
    expect(screen.container.textContent).toBe("");
  }
  state.offer = { appId: "photocraft", appName: "PhotoCraft" };
  state.queried = [];
  for (const props of [{ feedbackMode: "off" as const }, { runId: null }]) {
    await using screen = await mount(props);
    expect(screen.container.textContent).toBe("");
  }
  expect(state.queried.every((atom) => atom === null)).toBe(true);
});

it("sends only on Send, bound to the server's thread and run", async () => {
  reset();
  await using screen = await mount();
  await screen.getByRole("button", { name: "Want a mod for PhotoCraft? Tell us." }).click();
  await userEvent.fill(
    screen.getByRole("textbox", { name: "Your idea, in a sentence" }).element(),
    "Set a layer's opacity from chat",
  );
  expect(state.sent).toHaveLength(0);
  await screen.getByRole("button", { name: "Send", exact: true }).click();
  await expect.element(screen.getByText("Thanks. Your idea was sent.")).toBeVisible();
  expect(state.sent).toEqual([
    {
      environmentId,
      input: {
        threadId,
        runId,
        offer: { appId: "photocraft", appName: "PhotoCraft" },
        requestId: expect.any(String),
        idea: "Set a layer's opacity from chat",
      },
    },
  ]);
});

it("Don't ask again survives a remount", async () => {
  reset();
  {
    await using first = await mount();
    await first.getByRole("button", { name: "Don't ask again" }).click();
    await vi.waitFor(() => expect(first.container.textContent).toBe(""));
  }
  await using second = await mount();
  expect(second.container.textContent).toBe("");
  expect(state.sent).toHaveLength(0);
});
