import { describe, expect, it } from "vite-plus/test";
import {
  classifyGetDialog,
  classifyTarget,
  dedupeTargets,
  dialogNamedOtherTarget,
  dialogNamesTarget,
  findSilentSkips,
  setDifference,
} from "./store-journey-targets.ts";

const card = (name: string, extra: Partial<{ disabled: boolean; cardText: string }> = {}) => ({
  name,
  disabled: false,
  cardText: `${name} Design interfaces`,
  ...extra,
});

describe("store journey targets", () => {
  it("labels paid and unavailable cards separately from requestable ones", () => {
    expect(classifyTarget(card("FigCraft")).kind).toBe("requestable");
    expect(classifyTarget(card("Pro", { cardText: "Pro $12 per month" })).kind).toBe("paid");
    expect(classifyTarget(card("Offline", { disabled: true })).kind).toBe("unavailable");
  });

  it("never requests a name that has a paid or disabled twin", () => {
    const targets = dedupeTargets([card("A"), card("A", { disabled: true }), card("B")]);
    expect(targets.map((target) => [target.name, target.kind])).toEqual([
      ["A", "unavailable"],
      ["B", "requestable"],
    ]);
  });

  it("only accepts a dialog that names exactly the requested target", () => {
    expect(dialogNamesTarget("Connect AI to finish installing FigCraft.", "FigCraft")).toBe(true);
    expect(dialogNamesTarget("Connect AI to finish installing FigCraft Pro.", "FigCraft")).toBe(
      false,
    );
    expect(dialogNamesTarget("Connect AI to finish installing Squoosh", "FigCraft")).toBe(false);
    expect(dialogNamesTarget("Connect AI to finish installing C++ Lab.", "C++ Lab")).toBe(true);
  });

  it("names the wrong target on a cross-target mistake", () => {
    const all = ["FigCraft", "Squoosh"];
    expect(
      dialogNamedOtherTarget("Connect AI to finish installing Squoosh", "FigCraft", all),
    ).toBe("Squoosh");
    expect(
      dialogNamedOtherTarget("Connect AI to finish installing FigCraft", "FigCraft", all),
    ).toBeNull();
  });

  it("recognises the GitHub import dialog and rejects another app's", () => {
    const all = ["SVG-Edit", "StackEdit"];
    expect(classifyGetDialog("Get SVG-Edit\nConnect AI to continue", "SVG-Edit", all)).toEqual({
      kind: "github-import",
      namesTarget: true,
      wrongTarget: null,
    });
    expect(classifyGetDialog("Get StackEdit\nConnect AI to continue", "SVG-Edit", all)).toEqual({
      kind: "github-import",
      namesTarget: false,
      wrongTarget: "StackEdit",
    });
    expect(classifyGetDialog("Something else", "SVG-Edit", all).kind).toBe("other");
  });

  it("reports requestable targets that never got an outcome", () => {
    const discovered = dedupeTargets([card("A"), card("B"), card("C", { disabled: true })]);
    expect(findSilentSkips(discovered, [{ name: "A", ok: true }])).toEqual(["B"]);
    expect(
      findSilentSkips(discovered, [
        { name: "A", ok: true },
        { name: "B", ok: false },
      ]),
    ).toEqual([]);
  });

  it("diffs name sets", () => {
    expect(setDifference(["a", "b"], ["b"])).toEqual(["a"]);
  });
});
