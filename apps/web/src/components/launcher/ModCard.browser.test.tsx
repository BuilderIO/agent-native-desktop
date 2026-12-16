import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { ModCard } from "./ModCard";
import "~/index.css";

it("keeps Get, cancellation and removal separate from opening a mod", async () => {
  const get = vi.fn();
  const cancel = vi.fn();
  const remove = vi.fn();
  const view = (pending = false, installed = false) => (
    <GTProvider translations={{ en: {} }} locale="en">
      <ModCard
        name="Compact rows"
        summary="Show more rows."
        icon={null}
        installed={installed}
        pending={pending}
        onGet={get}
        onCancel={cancel}
        onRemove={remove}
      >
        <p>Preview</p>
      </ModCard>
    </GTProvider>
  );
  await using screen = await render(view());
  const button = (name: string) => screen.getByRole("button", { name, exact: true });
  await button("Compact rows").click();
  await expect.element(screen.getByText("Preview")).toBeVisible();
  expect(get).not.toHaveBeenCalled();
  await button("Get Compact rows").click();
  expect(get).toHaveBeenCalledTimes(1);
  await screen.rerender(view(true));
  await button("Back to mods").click();
  const ring = screen.getByRole("progressbar", { name: "Installing… Compact rows" });
  await expect.element(ring).toBeVisible();
  expect(ring.element().hasAttribute("aria-valuenow")).toBe(false);
  expect(button("Get Compact rows").query()).toBeNull();
  await button("Cancel Compact rows").click();
  expect(cancel).toHaveBeenCalledTimes(1);
  await screen.rerender(view());
  expect(ring.query()).toBeNull();
  await button("Get Compact rows").click();
  await screen.rerender(view(false, true));
  await button("Remove Compact rows").click();
  expect(get).toHaveBeenCalledTimes(2);
  expect(remove).toHaveBeenCalledTimes(1);
});
