import * as NodeVM from "node:vm";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { expect, it } from "vite-plus/test";
import { editorSaveNameScript } from "./EditorSaveNameGuest.ts";

const origin = "t3code://desktop.invalid";
const scriptFor = (app: string) =>
  editorSaveNameScript(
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
  expect(scriptFor("filmcraft")).toBe("");
});
