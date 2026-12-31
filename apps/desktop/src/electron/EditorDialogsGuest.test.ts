import * as NodeVM from "node:vm";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { expect, it } from "vite-plus/test";
import { editorDialogsScript } from "./EditorDialogsGuest.ts";

const origin = "t3code://desktop.invalid";
const scriptFor = (app: string) =>
  editorDialogsScript(
    new URL("t3code://" + app + ".artcraft.invalid/?control"),
    artcraftCatalog.find((item) => item.id === app)!.web!,
    origin,
  );

it("names an EffectCraft project without a prompt and never reuses the open project's name", () => {
  const win = { parent: {} } as { parent: object; prompt: (m: string, d: string) => string | null };
  NodeVM.runInNewContext(scriptFor("effectcraft").replace(/^<script>|<\/script>$/g, ""), {
    window: win,
  });
  const stamp = "\\d{4}-\\d\\d-\\d\\d \\d\\d\\.\\d\\d\\.\\d\\d";
  const save = (name: string) => win.prompt("Save project as:", name);

  expect(save("Untitled Project.ecproj")).toMatch(
    new RegExp(`^Untitled Project ${stamp}\\.ecproj$`),
  );
  expect(save("/Intro.v2 2026-12-01 09.08.07.ecproj")).toMatch(
    new RegExp(`^Intro\\.v2 ${stamp}\\.ecproj$`),
  );
  expect(save("/Intro 2026-12-01 09.08.07 copy.ecprojx")).toMatch(
    new RegExp(`^Intro copy ${stamp}\\.ecprojx$`),
  );
  expect(win.prompt("Another question", "x")).toBeNull();
  expect(scriptFor("deckcraft")).toBe("");
});

it.each(["filmcraft", "solidcraft"])("lets %s open files with an ordinary file field", (app) => {
  const run = (framed: boolean) => {
    const win: Record<string, unknown> = {
      showOpenFilePicker: () => {},
      showSaveFilePicker: () => {},
    };
    win.parent = framed ? {} : win;
    NodeVM.runInNewContext(scriptFor(app).replace(/^<script>|<\/script>$/g, ""), { window: win });
    return Object.keys(win);
  };
  expect(run(true)).toEqual(["showSaveFilePicker", "parent"]);
  expect(run(false)).toContain("showOpenFilePicker");
});

it.each(["filmcraft", "solidcraft"])(
  "keeps the file field fallback when %s reopens a cached archive after a Desktop update",
  (id) => {
    const cached = { version: "older", sha256: "previous" };
    const url = new URL(`t3code://${id}.artcraft.invalid/?control`);
    expect(editorDialogsScript(url, cached, origin)).toBe(scriptFor(id));
    url.search = "";
    expect(editorDialogsScript(url, cached, origin)).toBe(scriptFor(id));
    url.pathname = "/other.html";
    expect(editorDialogsScript(url, cached, origin)).toBe("");
  },
);
