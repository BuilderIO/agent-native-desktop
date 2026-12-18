import "~/index.css";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { createMemoryStorage } from "~/lib/storage";
import { act, render, stubGlobal } from "../../../test/render";
import { SharingWaitlist } from "./SharingWaitlist";

function Harness({ email }: { email: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Share
      </button>
      <SharingWaitlist signedInEmail={email} open={open} onOpenChange={setOpen} />
    </>
  );
}

it("submits an email to the app sharing waitlist", async () => {
  using fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
  await using screen = await render(<Harness email="signed-in@example.com" />);

  await screen.getByRole("button", { name: "Share" }).click();
  const dialog = page.getByRole("dialog", { name: "App sharing is coming soon" });
  await expect.element(dialog).toBeVisible();
  const input = dialog.getByRole("textbox", { name: "Email address" });
  await expect.element(input).toHaveValue("signed-in@example.com");
  const body = dialog.element().getBoundingClientRect();
  const field = input.element().getBoundingClientRect();
  expect(field.left - body.left).toBeGreaterThanOrEqual(16);
  expect(body.right - field.right).toBeGreaterThanOrEqual(16);
  const pending = Promise.withResolvers<Response>();
  fetchSpy.mockReturnValueOnce(pending.promise);
  const join = dialog.getByRole("button", { name: "Join waitlist" });
  await join.click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Share" }).click();
  await input.fill("another@example.test");
  await act(async () => pending.resolve(new Response()));
  await expect.element(input).toHaveValue("another@example.test");
  await join.click();
  await expect.element(dialog.getByRole("status")).toHaveTextContent("You're on the list");
  expect(fetchSpy).toHaveBeenCalledWith(
    "/api/mod-sharing-waitlist",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ email: "another@example.test" }),
    }),
  );
});

it("closes the waitlist on account change and retries only the current offline signup", async () => {
  using _storage = stubGlobal("localStorage", createMemoryStorage());
  const key = "t3:mod-sharing-waitlist:pending";
  localStorage.setItem(key, JSON.stringify(["unrelated@example.test"]));
  using request = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValue(new Response());
  const view = (email: string) => <Harness key={email} email={email} />;
  await using screen = await render(view("first@example.test"));
  const open = screen.getByRole("button", { name: "Share" });
  await open.click();
  const dialog = page.getByRole("dialog");
  const input = dialog.getByRole("textbox", { name: "Email address" });
  await input.fill("draft@example.test");
  await screen.rerender(view("second@example.test"));
  await expect.element(dialog).not.toBeInTheDocument();
  await open.click();
  await expect.element(input).toHaveValue("second@example.test");
  await dialog.getByRole("button", { name: "Join waitlist" }).click();
  await expect.element(dialog.getByText(/Saved on this device/)).toBeVisible();
  await expect.element(input).toHaveValue("second@example.test");
  expect(localStorage.getItem(key)).toBe(
    JSON.stringify(["unrelated@example.test", "second@example.test"]),
  );
  await dialog.getByRole("button", { name: "Retry" }).click();
  await expect.element(dialog.getByRole("status")).toHaveTextContent("You're on the list");
  expect(request.mock.calls.map(([, init]) => init?.body)).toEqual(
    Array(2).fill(JSON.stringify({ email: "second@example.test" })),
  );
  expect(localStorage.getItem(key)).toBe(JSON.stringify(["unrelated@example.test"]));
});
