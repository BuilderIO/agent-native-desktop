import { expect, it } from "vite-plus/test";
import { render } from "../../../test/render";
import { EditorFrame } from "./FigcraftTabs";

it("releases keyboard focus when an editor hides and keeps its document mounted", async () => {
  const editor = (visible: boolean) => (
    <div hidden={!visible}>
      <EditorFrame
        editorId="filmcraft"
        name="FilmCraft"
        url="about:blank"
        unified={false}
        appearance={undefined}
        visible={visible}
      />
    </div>
  );
  await using screen = await render(editor(true));
  const frame = screen.container.querySelector("iframe")!;
  frame.focus();
  expect(document.activeElement).toBe(frame);
  await screen.rerender(editor(false));
  expect(document.activeElement).not.toBe(frame);
  await screen.rerender(editor(true));
  expect(screen.container.querySelector("iframe")).toBe(frame);
});
