/** Built-in modules are bundled extension pages; hosted apps never supply executable modules. */
export const clipsSurface = Object.freeze({
  id: "clips",
  name: "Clips",
  entry: "recorder.html",
  permissions: ["tabCapture"] as const,
});
