import "~/index.css";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { GithubSearchConsent } from "./GithubSearchConsent";

const view = (onAnswer: () => void) => (
  <GTProvider translations={{ en: {} }} locale="en">
    <GithubSearchConsent suggested="private sample" onAnswer={onAnswer} />
  </GTProvider>
);

it("sends only the person's edited terms after an explicit search", async () => {
  const answer = vi.fn();
  await using screen = await render(view(answer));
  const terms = screen.getByRole("textbox", { name: "Search terms" });
  const search = screen.getByRole("button", { name: "Search GitHub" });
  await expect.element(terms).toHaveValue("private sample");
  await terms.fill("  ");
  await expect.element(search).toBeDisabled();
  await terms.fill("diagram editor");
  expect(answer).not.toHaveBeenCalled();
  await search.click();
  expect(answer.mock.calls).toEqual([[{ status: "approved", terms: "diagram editor" }]]);
});

it.each(["cancel", "escape"])("declines without returning the terms on %s", async (method) => {
  const answer = vi.fn();
  await using screen = await render(view(answer));
  await expect.element(screen.getByRole("dialog")).toBeVisible();
  if (method === "escape") await userEvent.keyboard("{Escape}");
  else await screen.getByRole("button", { name: "Cancel" }).click();
  expect(answer.mock.calls).toEqual([[{ status: "declined" }]]);
});
