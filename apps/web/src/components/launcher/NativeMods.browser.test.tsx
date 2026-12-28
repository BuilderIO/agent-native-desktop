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

const installs = vi.hoisted(() => ({ needingAI: vi.fn((_app: string): unknown => undefined) }));
vi.mock("./installSession", async (original) => ({
  ...(await original<typeof import("./installSession")>()),
  modInstallNeedingAI: installs.needingAI,
}));

it("offers Connect AI for a Get resumed after a restart, which this card did not start", async () => {
  const waiting = { state: "connecting", proceed: vi.fn(), cancel: vi.fn() };
  installs.needingAI.mockImplementation((app) => (app === "zed" ? waiting : undefined));
  using _reset = { [Symbol.dispose]: () => void installs.needingAI.mockReset() };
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
