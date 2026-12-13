export interface EditorSourceSpec {
  readonly id: "figcraft" | "photocraft";
  readonly name: string;
  readonly source: string;
  readonly version: string;
  readonly revision: string;
  readonly webDir: string;
  readonly cargoBin: string;
  readonly cargoProfile: string;
  readonly cargoFeatures?: readonly string[];
  readonly wasmBindgen: "0.2.129" | "0.2.130";
  readonly minRustMinor: number;
  readonly fontsSource: string;
  readonly fontsRevision: string;
  readonly canvasId: string;
  readonly editableRoots: readonly string[];
}

export const editorSourceSpecs: readonly EditorSourceSpec[] = [
  {
    id: "figcraft",
    name: "FigCraft",
    source: "https://github.com/storytold/figcraft",
    version: "0.20.0",
    revision: "7caa0f2a188a0ce83e7d50562dfff50d81705d20",
    webDir: "apps/figcraft-web",
    cargoBin: "figcraft-web",
    cargoProfile: "web-release",
    wasmBindgen: "0.2.129",
    minRustMinor: 95,
    fontsSource: "https://github.com/storytold/craft-fonts",
    fontsRevision: "24784f1552471dad877558495d2f3acfc50430c5",
    canvasId: "figcraft_canvas",
    editableRoots: ["apps/figcraft-web/", "crates/"],
  },
  {
    id: "photocraft",
    name: "PhotoCraft",
    source: "https://github.com/storytold/photocraft",
    version: "0.24.6",
    revision: "3d66f4ef4448acd3ff969884df052d4b8cacf2f7",
    webDir: "apps/photocraft-web",
    cargoBin: "photocraft-web",
    cargoProfile: "wasm-release",
    cargoFeatures: ["heif"],
    wasmBindgen: "0.2.130",
    minRustMinor: 100,
    fontsSource: "https://github.com/storytold/craft-fonts",
    fontsRevision: "cc9269cd8d8258785dac603fba3122e5d2556795",
    canvasId: "photocraft_canvas",
    editableRoots: ["apps/photocraft-web/", "crates/"],
  },
];

export function editorSourceById(id: string): EditorSourceSpec | undefined {
  return editorSourceSpecs.find((spec) => spec.id === id);
}

export function isSourceEditableEditor(id: string): id is EditorSourceSpec["id"] {
  return editorSourceSpecs.some((spec) => spec.id === id);
}
