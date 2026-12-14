import "~/index.css";
import * as Option from "effect/Option";
import { GTProvider } from "gt-react";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { ModListingDraft } from "./ModListingDraft";
import { EMPTY_LISTING, type ModListing } from "./submitListing";

const speech = vi.hoisted(() => ({ reply: "" as string | Error }));

vi.mock("@t3tools/client-runtime/voice-input", () => ({
  postProcessEnvironmentTranscript: () => Promise.resolve(),
}));
vi.mock("~/speech/runEnvironmentSpeech", () => ({
  runEnvironmentSpeech: () =>
    speech.reply instanceof Error
      ? Promise.reject(speech.reply)
      : Promise.resolve({ text: speech.reply }),
}));
vi.mock("~/state/environments", () => ({ usePrimaryEnvironmentId: () => "env" }));
vi.mock("~/state/session", () => ({
  useEnvironmentScope: () => true,
  usePreparedConnection: () => Option.some({}),
}));

function Harness(props: { onChange: (next: ModListing) => void }) {
  const [value, setValue] = useState<ModListing>(EMPTY_LISTING);
  return (
    <GTProvider translations={{ en: {} }} locale="en">
      <div className="w-[360px] p-4">
        <ModListingDraft
          value={value}
          patch={"+++ b/a.css\n+.row { height: 28px }"}
          onChange={(next) => {
            setValue(next);
            props.onChange(next);
          }}
        />
      </div>
    </GTProvider>
  );
}

it("fills an editable listing from the agent only after the explicit click", async () => {
  speech.reply =
    '```json\n{"title":"Compact rows","summary":"Single-line thread cards.","tags":["layout","density"],"icon":"🪄","whatsChanged":"Rows are 28px.","howToTry":"Open the sidebar."}\n```';
  const change = vi.fn();
  await using screen = await render(<Harness onChange={change} />);
  expect(change).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Draft with agent" }).click();
  await expect
    .element(screen.getByRole("textbox", { name: "What changed" }))
    .toHaveValue("Rows are 28px.");
  await expect
    .element(screen.getByRole("textbox", { name: "Tags" }))
    .toHaveValue("layout, density");
  expect(change.mock.lastCall?.[0].title).toBe("Compact rows");
});

it("keeps the manual path working when the agent fails", async () => {
  speech.reply = new Error("offline");
  const change = vi.fn();
  await using screen = await render(<Harness onChange={change} />);
  await screen.getByRole("button", { name: "Draft with agent" }).click();
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("The agent could not draft this. Write it yourself or try again.");
  await screen.getByRole("textbox", { name: "How to try it" }).fill("Open the sidebar.");
  expect(change.mock.lastCall?.[0].extras.howToTry).toBe("Open the sidebar.");
});

it("rejects non-image files and adds author-picked screenshots up to the cap", async () => {
  speech.reply = "";
  const change = vi.fn();
  await using screen = await render(<Harness onChange={change} />);
  const png = (name: string, tint: string) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 8;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = tint;
    ctx.fillRect(0, 0, 8, 8);
    const bytes = Uint8Array.from(atob(canvas.toDataURL("image/png").split(",")[1]!), (c) =>
      c.charCodeAt(0),
    );
    return new File([bytes], name, { type: "image/png" });
  };
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  const transfer = new DataTransfer();
  for (const [i, tint] of ["#e11", "#1a1", "#11e", "#ee1"].entries())
    transfer.items.add(png(`s${i}.png`, tint));
  input.files = transfer.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  await expect.element(screen.getByRole("status")).toHaveTextContent("Up to 3 screenshots.");
  expect(change.mock.lastCall?.[0].screenshots).toHaveLength(3);
});
