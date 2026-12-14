export interface RustTrunkEditorSourceSpec {
  readonly kind: "rust-trunk";
  readonly id: "figcraft" | "photocraft" | "pdfcraft";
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

export interface NodeViteEditorSourceSpec {
  readonly kind: "node-vite";
  readonly id: "excalidraw";
  readonly name: string;
  readonly source: string;
  readonly version: string;
  readonly revision: string;
  readonly webDir: string;
  readonly nodeMajor: 22;
  readonly yarnVersion: "1.22.22";
  readonly entryMarker: string;
  readonly editableRoots: readonly string[];
}

export interface BunViteEditorSourceSpec {
  readonly kind: "bun-vite";
  readonly id: "hyperframes";
  readonly name: string;
  readonly source: string;
  readonly version: string;
  readonly revision: string;
  readonly webDir: string;
  readonly nodeMajor: 22;
  readonly bunVersion: "1.4.5";
  readonly entryMarker: string;
  readonly editableRoots: readonly string[];
  readonly workspacePrereqFilters: readonly string[];
}

export type EditorSourceSpec =
  | RustTrunkEditorSourceSpec
  | NodeViteEditorSourceSpec
  | BunViteEditorSourceSpec;

export const editorSourceSpecs: readonly EditorSourceSpec[] = [
  {
    kind: "rust-trunk",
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
    kind: "rust-trunk",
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
  {
    kind: "rust-trunk",
    id: "pdfcraft",
    name: "PdfCraft",
    source: "https://github.com/storytold/pdfcraft",
    version: "0.23.2",
    revision: "1955e5635f37405e001a086eb00f06762d3296a7",
    webDir: "apps/pdfcraft-web",
    cargoBin: "pdfcraft-web",
    cargoProfile: "release",
    wasmBindgen: "0.2.129",
    minRustMinor: 95,
    fontsSource: "https://github.com/storytold/craft-fonts",
    fontsRevision: "b076417b5880bd4154bd22f00695b1d28c6bea83",
    canvasId: "pdfcraft",
    editableRoots: ["apps/pdfcraft-web/", "crates/"],
  },
  {
    kind: "node-vite",
    id: "excalidraw",
    name: "Excalidraw",
    source: "https://github.com/excalidraw/excalidraw",
    version: "0.18.1",
    revision: "a2ec2889babf7d2295469c6d90ebe77fae57df84",
    webDir: "excalidraw-app",
    nodeMajor: 22,
    yarnVersion: "1.22.22",
    entryMarker: "excalidraw",
    editableRoots: ["excalidraw-app/", "packages/excalidraw/"],
  },
  {
    kind: "bun-vite",
    id: "hyperframes",
    name: "HyperFrames",
    source: "https://github.com/heygen-com/hyperframes",
    version: "0.10.42",
    revision: "929059f380980ee733dcf44edc1784ac25eabab1",
    webDir: "packages/studio",
    nodeMajor: 22,
    bunVersion: "1.4.5",
    entryMarker: "hyperframes",
    editableRoots: ["packages/studio/src/"],
    workspacePrereqFilters: [
      "@hyperframes/{parsers,lint,studio-server,share}",
      "@hyperframes/core",
      "@hyperframes/{player,shader-transitions,sdk}",
    ],
  },
];

export function editorSourceById(id: string): EditorSourceSpec | undefined {
  return editorSourceSpecs.find((spec) => spec.id === id);
}

export function isSourceEditableEditor(id: string): id is EditorSourceSpec["id"] {
  return editorSourceSpecs.some((spec) => spec.id === id);
}
