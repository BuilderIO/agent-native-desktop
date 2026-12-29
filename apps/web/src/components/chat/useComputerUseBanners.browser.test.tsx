import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { useComputerUseBanners } from "./useComputerUseBanners";

const arm = vi.fn(async () => true);

vi.mock("~/state/computerUse", () => ({
  useComputerUsePhase: () => "ready",
  useComputerUsePendingRequest: () => null,
  useComputerUseSession: () => null,
}));
vi.mock("../computerUse/useComputerUseActions", () => ({
  useComputerUseActions: () => ({ arm, respond: vi.fn() }),
}));
vi.mock("../computerUse/useComputerUsePermissions", () => ({
  useComputerUsePermissions: () => ({ ready: true }),
}));
vi.mock("../computerUse/ComputerUseSetupDialog", () => ({ ComputerUseSetupDialog: () => null }));

function Probe(props: { besideEmbeddedApp: boolean; threadKey: string }) {
  const { items } = useComputerUseBanners({
    environmentId: "env" as EnvironmentId,
    threadId: "thread" as ThreadId,
    threadKey: props.threadKey,
    draftTarget: null,
    lastUserMessageText: "make the snippet say hi on my screen",
    enabled: true,
    besideEmbeddedApp: props.besideEmbeddedApp,
  } as unknown as Parameters<typeof useComputerUseBanners>[0]);
  return (
    <div>
      {items.map((item) => (
        <div key={item.id}>{item.actions}</div>
      ))}
    </div>
  );
}

const wrap = (node: React.ReactNode) => (
  <GTProvider locale="en" translations={{ en: {} }}>
    <AppAtomRegistryProvider>{node}</AppAtomRegistryProvider>
  </GTProvider>
);

it("does not offer computer use for 'on my screen' beside an embedded app", async () => {
  await using screen = await render(wrap(<Probe besideEmbeddedApp threadKey="a" />));
  expect(screen.container.querySelector("button")).toBeNull();
});

it("hides the suggestion for good once Allow succeeds", async () => {
  await using screen = await render(wrap(<Probe besideEmbeddedApp={false} threadKey="b" />));
  await screen.getByRole("button", { name: "Allow" }).click();
  expect(arm).toHaveBeenCalledOnce();
  await expect.poll(() => screen.container.querySelector("button")).toBeNull();
});
