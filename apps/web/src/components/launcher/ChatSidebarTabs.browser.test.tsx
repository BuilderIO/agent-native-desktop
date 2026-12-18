import "~/index.css";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { ChatSidebarTabs } from "./ChatSidebarTabs";

const titles = vi.hoisted(() => ({ current: {} as Record<string, string> }));
vi.mock("../../state/entities", () => ({
  useQuietThreadShell: (ref: { threadId: string } | null) =>
    ref ? { title: titles.current[ref.threadId] ?? "" } : null,
}));

const key = (id: string) => `env:${id}`;

it("labels tabs with the generated title, falls back to New chat, and closes only beside others", async () => {
  titles.current = { one: "Plan the launch" };
  const onSelect = vi.fn();
  const onClose = vi.fn();
  await using view = await render(
    <ChatSidebarTabs
      tabs={[key("one"), key("two")]}
      activeKey={key("one")}
      onSelect={onSelect}
      onClose={onClose}
    />,
  );
  await expect.element(view.getByText("Plan the launch")).toBeVisible();
  await expect.element(view.getByText("New chat")).toBeVisible();
  await expect
    .element(view.getByRole("button", { name: /Plan the launch/ }).first())
    .toHaveAttribute("aria-current", "page");
  expect(view.container.querySelectorAll("[data-chat-sidebar-tab] svg")).toHaveLength(0);
  const sibling = view.getByRole("button", { name: "New chat", exact: true });
  sibling.element().focus();
  await userEvent.keyboard("{Enter}");
  expect(onSelect).toHaveBeenCalledWith(key("two"));
  await userEvent.keyboard("{Tab}");
  await expect.element(view.getByRole("button", { name: "Close New chat" })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(onClose).toHaveBeenCalledWith(key("two"));

  await view.rerender(
    <ChatSidebarTabs
      tabs={[key("one")]}
      activeKey={key("one")}
      onSelect={onSelect}
      onClose={onClose}
    />,
  );
  await expect.element(view.getByRole("button", { name: /Close/ })).not.toBeInTheDocument();
});

it("overlays Close without moving the chat titles or their neighbors", async () => {
  titles.current = { one: "PhotoCraft", two: "Mods · Darkroom Layout" };
  const onClose = vi.fn();
  await using view = await render(
    <div className="flex w-96 bg-background p-2">
      <ChatSidebarTabs
        tabs={[key("one"), key("two")]}
        activeKey={key("one")}
        onSelect={vi.fn()}
        onClose={onClose}
      />
    </div>,
  );
  const tab = view.getByRole("button", { name: "PhotoCraft", exact: true });
  const title = tab.element().querySelector("span")!;
  const bounds = () =>
    [title, tab.element(), view.getByText("Mods · Darkroom Layout").element()].map((el) =>
      el.getBoundingClientRect().toJSON(),
    );
  await view.getByText("Mods · Darkroom Layout").hover();
  const before = bounds();
  const close = view.getByRole("button", { name: "Close PhotoCraft" });
  expect(getComputedStyle(tab.element()).maskImage).toBe("none");
  expect(getComputedStyle(close.element().parentElement!).position).toBe("absolute");
  tab.element().focus();
  await userEvent.keyboard("{Tab}");
  await expect.element(close).toHaveFocus();
  expect(getComputedStyle(tab.element()).maskImage).toContain("linear-gradient");
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  expect(getComputedStyle(tab.element()).maskImage).toBe("none");
  await tab.hover();
  expect(getComputedStyle(tab.element()).maskImage).toContain("linear-gradient");
  expect(bounds()).toEqual(before);
  // Move directly from the neighboring tab to Close, without crossing the title first.
  await view.getByText("Mods · Darkroom Layout").hover();
  expect(getComputedStyle(close.element().parentElement!).opacity).toBe("0");
  await close.click();
  expect(onClose).toHaveBeenCalledWith(key("one"));
});
