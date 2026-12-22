import { expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import {
  AppManageRequest,
  AppManageResult,
  AppUpdateSuggestion,
  EditorContent,
  EditorContentRequest,
  EditorSceneUpdate,
  WorkspaceAppTurnGrantResult,
} from "./agentNativeApps.ts";

it("accepts bounded Excalidraw text controls and rejects invalid values", () => {
  const decode = Schema.decodeUnknownSync(EditorSceneUpdate);
  const label = { id: "label", fontSize: 36, textAlign: "right", verticalAlign: "bottom" };
  expect(decode(label)).toEqual(label);
  for (const invalid of [
    { fontSize: 0 },
    { fontSize: 513 },
    { fontSize: 13.5 },
    { fontSize: "XL" },
    { textAlign: "top" },
    { verticalAlign: "left" },
  ]) {
    expect(() => decode({ ...label, ...invalid })).toThrow();
  }
});

it("validates suggestion bounds and question labels without changing the request", () => {
  const decode = Schema.decodeUnknownSync(AppUpdateSuggestion);
  const valid = {
    label: "Add a GitHub filter?",
    prompt: "Save a GitHub notifications split in Mail.",
  };
  expect(decode(valid)).toEqual(valid);
  expect(decode({ label: `Add ${"x".repeat(55)}?`, prompt: "x".repeat(300) }).prompt).toHaveLength(
    300,
  );
  for (const invalid of [
    { ...valid, label: "Save a filter?" },
    { ...valid, label: "Add a filter" },
    { ...valid, label: "Add a\nfilter?" },
    { ...valid, label: `Add ${"x".repeat(56)}?` },
    { ...valid, prompt: " " },
    { ...valid, prompt: "x".repeat(301) },
  ])
    expect(() => decode(invalid)).toThrow();
});

it("accepts only 1 to 512 visible ASCII characters without spaces for turn grants", () => {
  const decode = Schema.decodeUnknownSync(WorkspaceAppTurnGrantResult);
  for (const grantId of ["!", "~", "x".repeat(512), "!~opaque-123"])
    expect(decode({ grantId })).toEqual({ grantId });
  for (const grantId of [
    "",
    " ",
    " padded ",
    "a b",
    "☃",
    "a\u0000b",
    "a\tb",
    "a\r\nb",
    "a\n",
    "a\r",
    "a\r\n",
    "\x7f",
    "x".repeat(513),
  ])
    expect(() => decode({ grantId })).toThrow();
});

it("bounds each screen, the whole transaction and unframed drawings independently", () => {
  const decode = Schema.decodeUnknownSync(EditorContent);
  const target = "12345678-abcd-4000-8012-123456789012";
  const box = { type: "rectangle", x: 0, y: 0, width: 10, height: 10, color: "#123456" };
  const frame = { ...box, type: "frame", name: "Home" };
  const layers = Array.from({ length: 63 }, () => box);
  const screens = [frame, ...layers, frame, ...layers, frame, ...layers];
  expect(decode({ target, elements: screens }).elements).toHaveLength(192);
  expect(() => decode({ target, elements: [...screens, frame] })).toThrow();
  expect(() => decode({ target, elements: [frame, frame, ...layers, box] })).toThrow();
  expect(decode({ target, elements: [...layers, box] }).elements).toHaveLength(64);
  expect(() => decode({ target, elements: [...layers, box, box] })).toThrow();
});

it("says why a drawing batch was rejected, so the next call can differ", () => {
  const decode = Schema.decodeUnknownSync(Schema.toCodecJson(EditorContent), { errors: "all" });
  const target = "12345678-abcd-4000-8012-123456789012";
  const color = "#2980b9";
  const box = { type: "rectangle", x: 40, y: 40, width: 200, height: 70, color };
  const arrow = { type: "arrow", x: 140, y: 110, width: 0, height: 60, color };
  const frame = { type: "frame", name: "Sign up", x: 0, y: 0, width: 400, height: 300, color };

  const rejection = (elements: ReadonlyArray<object>) => {
    try {
      decode({ target, elements });
    } catch (error) {
      return String((error as Error).message);
    }
    throw new Error("Expected the batch to be rejected.");
  };
  // The first JSON value quoted after "for example: ".
  const example = (message: string) =>
    JSON.parse(/for example: (\[[^\]]*\]|\{[^}]*\})/.exec(message)![1]!) as object | object[];

  // MCP collects every issue. A repeated layer mistake should need just one correction.
  const bad = Array.from({ length: 61 }, () => ({ ...box, width: 0 }));
  const issues = rejection([frame, ...bad, { ...box, type: "text", text: " " }]);
  expect(issues.match(/Only arrows/g)).toHaveLength(1);
  expect(issues).toContain("nonblank text");

  const imageRef = "11234567-abcd-4000-8012-123456789012";
  const photo = { ...box, imageRef };
  expect(decode({ target, elements: [frame, photo] }).elements[1]?.imageRef).toBe(imageRef);
  expect(rejection([photo])).toContain("imageRef");
  expect(rejection([frame, { ...photo, type: "text", text: "Caption" }])).toContain("imageRef");
  expect(() => decode({ target, elements: [frame, { ...photo, imageRef: "file.png" }] })).toThrow();

  const placement = { anchor: "arrow", side: "below" };
  expect(decode({ target, elements: [box], placement }).placement).toEqual(placement);
  expect(() =>
    decode({ target, elements: [box], placement: { ...placement, side: "near" } }),
  ).toThrow();
  for (const shape of [arrow, { ...box, type: "triangle" }, { ...box, type: "diamond" }]) {
    const message = rejection([frame, shape]);
    expect(message).not.toMatch(/remove (the|every) frame/i);
    const corrected = decode({ target, elements: example(message) });
    expect(corrected.elements[0]?.type).toBe("frame");
  }
  const misplacedFrame = rejection([arrow, frame]);
  expect(misplacedFrame).toContain("remove every frame");
  const drawing = decode({
    target,
    elements: example(misplacedFrame.slice(misplacedFrame.lastIndexOf("for example: "))),
  });
  const boxes = drawing.elements.filter((element) => element.type === "rectangle");
  const labels = drawing.elements.filter((element) => element.type === "text");
  expect(boxes).toHaveLength(2);
  expect(labels).toHaveLength(2);
  const ink = drawing.elements.find((element) => element.type === "arrow")?.color.toLowerCase();
  expect(ink).toBe("#1e1e1e");
  for (const label of labels) expect(label.color.toLowerCase()).toBe(ink);
  for (const box of boxes) expect(box.color.toLowerCase()).not.toBe(ink);

  const lateFrame = rejection([box, frame]);
  expect(lateFrame).toContain("FigCraft screen");
  expect(() => decode({ target, elements: example(lateFrame) })).not.toThrow();

  const labelledArrow = rejection([{ ...arrow, text: "goes to" }]);
  expect(labelledArrow).toContain("Remove text from the arrow");
  expect(() => decode({ target, elements: [example(labelledArrow)] })).not.toThrow();

  expect(() => decode({ target, elements: [box, arrow] })).not.toThrow();
});

it("accepts diamonds and triangles in a drawing but not beside a FigCraft frame", () => {
  const decode = Schema.decodeUnknownSync(EditorContent);
  const target = "12345678-abcd-4000-8012-123456789012";
  const shape = (type: string) => ({ type, x: 0, y: 0, width: 80, height: 60, color: "#a5d8ff" });
  const shapes = ["rectangle", "ellipse", "diamond", "triangle"].map(shape);
  expect(decode({ target, elements: shapes }).elements).toHaveLength(4);
  const frame = { ...shape("frame"), name: "Home", width: 400, height: 300 };
  expect(() => decode({ target, elements: [frame, shape("diamond")] })).toThrow();
});

const decodeRequest = Schema.decodeUnknownSync(EditorContentRequest);
it("accepts native code windows in an unframed drawing only", () => {
  const decode = Schema.decodeUnknownSync(EditorContent);
  const target = "12345678-abcd-4000-8012-123456789012";
  const window = {
    type: "codeWindow",
    x: 0,
    y: 0,
    width: 420,
    height: 1,
    color: "#000000",
    codeWindow: { language: "typescript", title: "a.ts", code: "const a = 1;" },
  };
  expect(decode({ target, elements: [window] }).elements).toHaveLength(1);
  for (const extra of [
    { name: "Home" },
    { text: "hi" },
    { imageRef: "12345678-abcd-4000-8012-123456789013" },
    { codeWindow: { language: "cobol", code: "x" } },
    { codeWindow: { language: "json", code: "" } },
    { codeWindow: undefined },
  ])
    expect(() => decode({ target, elements: [{ ...window, ...extra }] })).toThrow();
  const frame = {
    type: "frame",
    name: "Home",
    x: 0,
    y: 0,
    width: 400,
    height: 300,
    color: "#a5d8ff",
  };
  expect(() => decode({ target, elements: [frame, window] })).toThrow();
  expect(() =>
    decode({ target, elements: [window, { ...window, type: "rectangle", codeWindow: undefined }] }),
  ).toThrow();
  expect(() => decode({ target, elements: [window, window] })).toThrow();
  expect(() =>
    decode({ target, placement: { anchor: "arrow", side: "below" }, elements: [window] }),
  ).toThrow();
  expect(() =>
    decodeRequest({
      operation: "createContent",
      confirm: true,
      target,
      placement: { anchor: "arrow", side: "below" },
      elements: [window],
    }),
  ).toThrow();
});

const decodeManageRequest = Schema.decodeUnknownSync(AppManageRequest);
const decodeManageResult = Schema.decodeUnknownSync(AppManageResult);

it("accepts only the Mac app, T3 and Desktop update targets and their actions", () => {
  const decode = decodeManageRequest;
  for (const target of ["mac_app", "t3", "t3_build", "t3_mods", "t3_upstream", "desktop"])
    for (const action of ["status", "check", "install", "update"])
      expect(decode({ operation: "manageApp", target, action })).toEqual({
        operation: "manageApp",
        target,
        action,
      });
  for (const invalid of [
    { operation: "manageApp", target: "slides", action: "update" },
    { operation: "manageApp", target: "desktop", action: "restart" },
    { operation: "manageApp", target: "desktop" },
    { operation: "openRecentApp", target: "desktop", action: "update" },
  ])
    expect(() => decode(invalid)).toThrow();
  expect(
    decodeManageResult({
      status: "busy",
      message: "Queued",
      reopenBlocked: true,
    }),
  ).toMatchObject({ status: "busy", reopenBlocked: true });
});
