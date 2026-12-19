import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { ModIdeaRequest } from "./ModIdeaRequest";
import "~/index.css";

type Request = { readonly requestId: string; readonly idea: string };

async function mount(submit?: (request: Request) => Promise<{ sent: boolean }>) {
  const onSubmit = vi.fn(submit ?? (async () => ({ sent: true })));
  const onOptOut = vi.fn();
  const container = document.createElement("div");
  container.style.width = "420px";
  const screen = await render(
    <ModIdeaRequest
      offer={{ appId: "photocraft", appName: "PhotoCraft" }}
      onSubmit={onSubmit}
      onOptOut={onOptOut}
    />,
    { container },
  );
  return { screen, onSubmit, onOptOut };
}

type Screen = Awaited<ReturnType<typeof mount>>["screen"];
const offer = (screen: Screen) =>
  screen.getByRole("button", { name: "Want a mod for PhotoCraft? Tell us." });
const field = (screen: Screen) => screen.getByRole("textbox", { name: "Your idea, in a sentence" });
const sendButton = (screen: Screen) => screen.getByRole("button", { name: "Send", exact: true });

async function write(screen: Screen, text: string) {
  await offer(screen).click();
  await userEvent.fill(field(screen).element(), text);
}

it("opens with an empty field, sends nothing on open, and discards a cancelled draft", async () => {
  const { screen, onSubmit } = await mount();
  await offer(screen).click();
  await expect.element(field(screen)).toHaveValue("");
  await expect.element(sendButton(screen)).toBeDisabled();
  await userEvent.fill(field(screen).element(), "Let me fade a layer to a set opacity");
  await screen.getByRole("button", { name: "Don't send" }).click();
  await offer(screen).click();
  await expect.element(field(screen)).toHaveValue("");
  await userEvent.type(field(screen).element(), "draft");
  await userEvent.keyboard("{Escape}");
  await expect.element(offer(screen)).toBeVisible();
  expect(onSubmit).not.toHaveBeenCalled();
  await screen.unmount();
});

it("Don't ask again opts out without sending anything", async () => {
  const { screen, onSubmit, onOptOut } = await mount();
  await screen.getByRole("button", { name: "Don't ask again" }).click();
  expect(onOptOut).toHaveBeenCalledOnce();
  expect(onSubmit).not.toHaveBeenCalled();
  await screen.unmount();
});

it("sends the previewed idea once on a double click, and waits through Escape", async () => {
  let release!: () => void;
  const { screen, onSubmit } = await mount(
    () => new Promise((resolve) => (release = () => resolve({ sent: true }))),
  );
  await write(screen, "  Set a layer's opacity from chat  ");
  await expect
    .element(screen.getByText("PhotoCraft: Set a layer's opacity from chat"))
    .toBeVisible();
  const button = sendButton(screen).element() as HTMLButtonElement;
  button.click();
  button.click();
  await userEvent.keyboard("{Escape}");
  await expect.element(field(screen)).toBeVisible();
  release();
  await expect.element(screen.getByText("Thanks. Your idea was sent.")).toBeVisible();
  expect(onSubmit).toHaveBeenCalledTimes(1);
  expect(onSubmit).toHaveBeenCalledWith({
    requestId: expect.any(String),
    idea: "  Set a layer's opacity from chat  ",
  });
  await screen.unmount();
});

it("keeps the draft on failure, reusing the request id only for an identical retry", async () => {
  const ids: string[] = [];
  const { screen } = await mount(async (request) => {
    ids.push(request.requestId);
    if (ids.length === 1) throw new Error("no");
    if (ids.length === 2) throw Object.assign(new Error("no"), { reason: "private_details" });
    return { sent: true };
  });
  await write(screen, "Fade layers");
  await sendButton(screen).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Could not send the idea. Try again.");
  await expect.element(field(screen)).toHaveValue("Fade layers");
  await sendButton(screen).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("The idea holds private details. Remove them and try again.");
  await userEvent.fill(field(screen).element(), "Fade layers slowly");
  await sendButton(screen).click();
  await expect.element(screen.getByRole("status")).toBeVisible();
  expect(ids[0]).toBe(ids[1]);
  expect(ids[2]).not.toBe(ids[1]);
  await screen.unmount();
});

it("says so when the idea stayed on this device", async () => {
  const { screen } = await mount(async () => ({ sent: false }));
  await write(screen, "Fade layers");
  await sendButton(screen).click();
  await expect
    .element(screen.getByText("Your idea was kept on this device and not sent."))
    .toBeVisible();
  await screen.unmount();
});
