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

it("grants write only to the two Excalidraw frame sources without enabling popups", async () => {
  const local = location.protocol + "//excalidraw.artcraft.invalid/";
  const editor = (editorId: string, url: string) => (
    <EditorFrame
      editorId={editorId}
      name={editorId}
      url={url}
      unified={false}
      appearance={undefined}
      visible
    />
  );
  await using screen = await render(editor("excalidraw", "about:blank"));
  const frame = screen.container.querySelector("iframe")!;
  for (const [id, url, allowed] of [
    ["excalidraw", local, true],
    ["excalidraw", "about:blank", false],
    ["excalidraw", local + "other", false],
    ["filmcraft", local, false],
  ] as const) {
    await screen.rerender(editor(id, url));
    expect(frame.allow).toBe(allowed ? "clipboard-write 'src'" : "");
    expect(frame.sandbox.contains("allow-popups")).toBe(false);
  }
});
