import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { QuestionsAppCard } from "./QuestionsAppCard";

it("submits the selected choice with its optional note", async () => {
  const onSubmit = vi.fn();
  await using screen = await render(
    <QuestionsAppCard
      prompt="Should the change ship?"
      options={[
        { label: "Yes", value: "yes" },
        { label: "No", value: "no" },
      ]}
      allowNote
      onSubmit={onSubmit}
    />,
  );

  await userEvent.click(screen.getByRole("button", { name: "Yes" }));
  await userEvent.type(screen.getByRole("textbox", { name: "Optional note" }), "After review");
  await userEvent.click(screen.getByRole("button", { name: "Submit answer" }));

  expect(onSubmit).toHaveBeenCalledWith("yes", "After review");
});
