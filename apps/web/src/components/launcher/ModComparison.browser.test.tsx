import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { T3ModCard, T3ModComparison } from "./T3ModCard";

it("lets the drawer compare the same threads with the keyboard and shows both at wider widths", async () => {
  const comparison = (width: number) => (
    <GTProvider translations={{ en: {} }} locale="en">
      <div style={{ width }}>
        <T3ModComparison name="Compact rows" />
      </div>
    </GTProvider>
  );
  await using screen = await render(comparison(320));
  await expect
    .element(screen.getByText("The single-line layout hides project and computer names."))
    .toBeVisible();
  const before = screen.getByRole("button", { name: "Before" });
  const after = screen.getByRole("button", { name: "After" });
  await expect.element(after).toHaveAttribute("aria-pressed", "true");
  await after.click();
  await userEvent.keyboard("{ArrowLeft}{Enter}");
  await expect.element(before).toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByRole("img", { name: "Compact rows · Before" })).toBeVisible();
  await screen.rerender(comparison(680));
  await expect.element(screen.getByRole("img", { name: "Compact rows · After" })).toBeVisible();
  await expect.element(screen.getByRole("img", { name: "Compact rows · Before" })).toBeVisible();
  await expect.element(after).not.toBeInTheDocument();
});

it("never illustrates a different patch with a copied name and instructions", async () => {
  const select = vi.fn();
  await using screen = await render(
    <GTProvider translations={{ en: {} }} locale="en">
      <T3ModCard
        installed={false}
        onSelect={select}
        mod={{
          version: 1,
          app: "t3",
          base: "38bf07b48706076ac2138b0cb508312acc2feb15",
          name: "Compact rows",
          instructions: "Show each sidebar thread card on a single line.",
          patch: "+different",
        }}
      />
    </GTProvider>,
  );
  await expect
    .element(screen.getByText("Show each sidebar thread card on a single line."))
    .toBeVisible();
  await expect.element(screen.getByRole("img")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Get Compact rows" }).click();
  expect(select).toHaveBeenCalledOnce();
});

it.each([
  ["simple-sidebar", "Simple Sidebar"],
  ["browser-element-picker", "Browser Element Picker"],
] as const)(
  "opens %s for review and keeps its installed state readable at narrow widths",
  async (kind, name) => {
    const select = vi.fn();
    const card = (installed: boolean) => (
      <GTProvider translations={{ en: {} }} locale="en">
        <div className="@container" style={{ width: 310 }}>
          <T3ModCard
            featured
            kind={kind}
            installed={installed}
            onSelect={select}
            mod={{
              version: 1,
              app: "t3",
              base: "38bf07b48706076ac2138b0cb508312acc2feb15",
              name,
              instructions: "Keep chats in order while agents work.",
              patch: "fixture",
            }}
          />
        </div>
      </GTProvider>
    );
    await using screen = await render(card(false));
    await expect.element(screen.getByText("Featured")).not.toBeInTheDocument();
    const get = screen.getByRole("button", { name: `Get ${name}` });
    await expect.element(get).toBeVisible();
    expect(get.element().scrollWidth).toBeLessThanOrEqual(310);
    await screen.getByText(name, { exact: true }).click();
    expect(select).not.toHaveBeenCalled();
    await get.click();
    expect(select).toHaveBeenCalledOnce();
    await screen.rerender(card(true));
    await expect.element(get).not.toBeInTheDocument();
    await expect.element(screen.getByText("Installed")).toBeVisible();
    await screen.getByRole("button", { name: `View ${name}` }).click();
    expect(select).toHaveBeenCalledTimes(2);
  },
);
