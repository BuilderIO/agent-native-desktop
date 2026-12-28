import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { TooltipProvider } from "../ui/tooltip";
import { NativeModCard } from "./NativeMods";

vi.mock("./modInstall", async (original) => ({
  ...(await original<typeof import("./modInstall")>()),
  runModInstall: (async (_app, id, _name, _router, apply, options) => {
    const signal = options!.signal!;
    if (id === "middle") {
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
      return false;
    }
    return !!(await apply(signal));
  }) satisfies typeof import("./modInstall").runModInstall,
}));

const installs = vi.hoisted(() => ({
  pending: vi.fn((_app: string): unknown => undefined),
  listeners: new Set<() => void>(),
}));
vi.mock("./installSession", async (original) => ({
  ...(await original<typeof import("./installSession")>()),
  pendingModInstall: installs.pending,
  subscribeInstalls(listener: () => void) {
    installs.listeners.add(listener);
    return () => void installs.listeners.delete(listener);
  },
}));

it("offers Connect AI for a Get resumed after a restart, which this card did not start", async () => {
  const waiting = { state: "connecting", proceed: vi.fn(), cancel: vi.fn() };
  installs.pending.mockImplementation((app) => (app === "zed" ? waiting : undefined));
  using _reset = { [Symbol.dispose]: () => void installs.pending.mockReset() };
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        <NativeModCard
          appId="zed"
          mod={{
            id: "resumed",
            name: "resumed",
            summary: "resumed",
            installed: false,
            get: async () => {},
            remove: async () => {},
          }}
        />
      </TooltipProvider>
    </GTProvider>,
  );
  await screen.getByRole("button", { name: "Connect AI to finish installing resumed" }).click();
  expect(waiting.proceed).toHaveBeenCalledOnce();
  await screen.getByRole("button", { name: "Cancel resumed" }).click();
  expect(waiting.cancel).toHaveBeenCalledOnce();
  // Once the step is used the row keeps its progress instead of offering Get again.
  installs.pending.mockReturnValue({ ...waiting, proceed: undefined });
  for (const listener of installs.listeners) listener();
  await expect.element(screen.getByRole("progressbar")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /^Get/ })).not.toBeInTheDocument();
});

it("keeps the first writer ahead of the third when the middle Get stops before its claim", async () => {
  const gate = Promise.withResolvers<void>();
  const writes: string[] = [];
  const card = (appId: string, id: string) => (
    <NativeModCard
      appId={appId}
      mod={{
        id,
        name: id,
        summary: id,
        installed: false,
        async get() {
          writes.push(id);
          if (id === "first") await gate.promise;
        },
        remove: async () => {},
      }}
    />
  );
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <TooltipProvider>
        {card("zed", "first")}
        {card("zed", "middle")}
        {card("zed", "third")}
        {card("ghostty", "other")}
      </TooltipProvider>
    </GTProvider>,
  );
  const click = (name: string) => screen.getByRole("button", { name, exact: true }).click();
  try {
    await click("Get first");
    await click("Get middle");
    await click("Get third");
    await click("Cancel middle");
    await click("Get other");
    expect(writes).toEqual(["first", "other"]);
  } finally {
    gate.resolve();
  }
  await vi.waitFor(() => expect(writes).toEqual(["first", "other", "third"]));
});
