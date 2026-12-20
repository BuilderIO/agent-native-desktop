import { describe, expect, it } from "vite-plus/test";
import {
  clusterNearShades,
  parseSolidColor,
  shadeDeltaE,
  svgeditMods,
} from "../../../../../agent-native/upstream/packages/mods/desktop/localWeb/svgeditMods.ts";

describe("SVG-Edit mods", () => {
  it("parses explicit solid colors and excludes gradients, none, transparent, and inherit", () => {
    expect(parseSolidColor("#2563eb")?.hex).toBe("#2563eb");
    expect(parseSolidColor("#abc")?.hex).toBe("#aabbcc");
    expect(parseSolidColor("rgb(37, 99, 235)")?.hex).toBe("#2563eb");
    expect(parseSolidColor("red")?.hex).toBe("#ff0000");
    expect(parseSolidColor("url(#grad1)")).toBeNull();
    expect(parseSolidColor("none")).toBeNull();
    expect(parseSolidColor("transparent")).toBeNull();
    expect(parseSolidColor("inherit")).toBeNull();
    expect(parseSolidColor("rgba(37, 99, 235, 0.5)")).toBeNull();
  });

  it("clusters near-identical solid shades while keeping distinct colors separate", () => {
    const counts = new Map([
      ["#2563eb", 4],
      ["#2765ed", 2],
      ["#2360e6", 1],
      ["#ef4444", 3],
    ]);
    const clusters = clusterNearShades(counts);
    expect(clusters).toHaveLength(1);
    expect(clusters[0]!.targetHex).toBe("#2563eb");
    expect(clusters[0]!.totalShapes).toBe(7);
    expect(clusters[0]!.shades.map((s) => s.hex)).toEqual(["#2563eb", "#2765ed", "#2360e6"]);
    expect(shadeDeltaE(parseSolidColor("#2563eb")!, parseSolidColor("#ef4444")!)).toBeGreaterThan(
      50,
    );
  });

  it("exposes both independently toggleable SVG-Edit mods with zero em-dashes", () => {
    expect(svgeditMods.map((m) => m.id)).toEqual(["select-matching-paint", "merge-shades"]);
    for (const mod of svgeditMods) {
      expect(mod.script).toBeTruthy();
      expect(mod.name).not.toContain("\u2014");
      expect(mod.description).not.toContain("\u2014");
    }
  });
});
