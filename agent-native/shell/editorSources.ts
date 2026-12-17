import { skylineRelease, skylineSource } from "@agent-native/shell/skylineSource";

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

export interface NodeRollupEditorSourceSpec extends Omit<
  NodeViteEditorSourceSpec,
  "kind" | "id" | "yarnVersion"
> {
  readonly kind: "node-rollup";
  readonly id: "squoosh";
}

export interface NodeAngularEditorSourceSpec extends Omit<
  NodeViteEditorSourceSpec,
  "kind" | "id" | "yarnVersion"
> {
  readonly kind: "node-angular";
  readonly id: "super-productivity";
}

export interface BunViteEditorSourceSpec {
  readonly kind: "bun-vite";
  readonly id: "hyperframes" | "opencode";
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

// A pnpm monorepo built on this device. The manifest names the install filters, the build command
// and its output directory, so another pnpm app needs no new runner branch.
interface PnpmWorkspaceEditorSourceSpec {
  readonly name: string;
  readonly source: string;
  readonly version: string;
  readonly revision: string;
  readonly webDir: string;
  readonly nodeMajor: 26;
  readonly pnpmVersion: string;
  readonly entryMarker: string;
  readonly editableRoots: readonly string[];
  /** `pnpm install --filter` selectors, so only what the web bundle needs is installed. */
  readonly installFilters: readonly string[];
  /** Workspace packages that must be built before the web bundle, in order. */
  readonly workspacePrereqs: readonly {
    readonly dir: string;
    readonly filters?: readonly string[];
    /** Package script to run. Defaults to `build`. */
    readonly script?: string;
  }[];
  /** Run in `webDir`. `pnpm` runs a package script or binary, `node` runs a file. */
  readonly build: { readonly program: "node" | "pnpm"; readonly args: readonly string[] };
  /** The build output, relative to `webDir`. */
  readonly distDir: string;
  /** Sparse-checkout rules. Directories under another license are never written to disk. */
  readonly sparseRules?: readonly string[];
}

export interface PnpmEsbuildEditorSourceSpec extends PnpmWorkspaceEditorSourceSpec {
  readonly kind: "pnpm-esbuild";
  readonly id: "posthog";
  readonly sparseRules: readonly string[];
}

export interface PnpmViteEditorSourceSpec extends PnpmWorkspaceEditorSourceSpec {
  readonly kind: "pnpm-vite";
  readonly id: "univer";
}

export type PnpmEditorSourceSpec = PnpmEsbuildEditorSourceSpec | PnpmViteEditorSourceSpec;

export const isPnpmEditorSource = (spec: { readonly kind: string }): spec is PnpmEditorSourceSpec =>
  spec.kind === "pnpm-esbuild" || spec.kind === "pnpm-vite";

// Skyline is built from a scratch checkout with npm and Vite. Its brand files and the reviewed
// base patches ship with the app under `modsDir`; `baseOnlyPaths` may change in a base patch only.
export interface NpmViteEditorSourceSpec {
  readonly kind: "npm-vite";
  readonly id: "skyline";
  readonly name: string;
  readonly source: string;
  readonly version: string;
  readonly revision: string;
  readonly webDir: string;
  readonly nodeMajor: 24;
  readonly nodeMinMinor: 15;
  readonly entryMarker: string;
  readonly editableRoots: readonly string[];
  readonly modsDir: string;
  readonly baseOnlyPaths: readonly string[];
}

export type EditorSourceSpec = (
  | RustTrunkEditorSourceSpec
  | NodeViteEditorSourceSpec
  | NodeRollupEditorSourceSpec
  | NodeAngularEditorSourceSpec
  | BunViteEditorSourceSpec
  | PnpmEditorSourceSpec
  | NpmViteEditorSourceSpec
) & {
  readonly reviewedPatchSha256?: string;
  readonly additionalReviewedPatches?: readonly {
    readonly name: string;
    readonly description: string;
    readonly sha256: string;
  }[];
};

export const skylineEditorSpec: NpmViteEditorSourceSpec = {
  kind: "npm-vite",
  id: skylineSource.id,
  name: skylineSource.name,
  source: skylineSource.upstream,
  version: skylineSource.version,
  revision: skylineSource.revision,
  webDir: ".",
  nodeMajor: 24,
  nodeMinMinor: 15,
  entryMarker: "skyline",
  editableRoots: ["src/"],
  modsDir: "telegram",
  baseOnlyPaths: [
    "index.html",
    "plugins/webManifest.ts",
    "src/assets/localization/fallback.strings",
  ],
};


// Univer stays out of the Store until its checks pass on a signed build.
export const univerStoreEnabled: boolean = false;

export const univerEditorSpec: PnpmViteEditorSourceSpec & EditorSourceSpec = {
  kind: "pnpm-vite",
  id: "univer",
  name: "Univer Sheets",
  source: "https://github.com/dream-num/univer",
  version: "1.6.3",
  revision: "fbd23961232b6704a14c4ff91ab567f20d89023e",
  webDir: "examples",
  nodeMajor: 26,
  pnpmVersion: "12.21.0",
  entryMarker: "univer",
  editableRoots: ["examples/index.html", "examples/src/"],
  installFilters: ["univer-examples..."],
  // Install scripts stay off, so run the upstream `prepare` generators the web bundle imports.
  workspacePrereqs: [
    {
      dir: "",
      filters: [
        "@univerjs/design",
        "@univerjs/engine-render",
        "@univerjs/sheets-conditional-formatting",
        "@univerjs/ui",
      ],
      script: "prepare",
    },
    { dir: "", filters: ["@univerjs/preset-sheets-*"], script: "prepare" },
  ],
  build: { program: "pnpm", args: ["exec", "vite", "build", "--base", "./", "--sourcemap", "false"] },
  distDir: "dist",
  reviewedPatchSha256: "73bf9d8d269209e6954c644e95f447b11c670e11e05442c383a8bab806fa37d5",
  additionalReviewedPatches: [
    {
      name: "Formula Helper",
      description:
        "Search everyday formulas and add one below your selected cells, filled in for you. It never reads what is in your cells.",
      sha256: "bcce61c65082b90a82d7eea6c2844767278bd030ef92e71f87acb27e55992086",
    },
  ],
};

export const editorSourceSpecs: readonly EditorSourceSpec[] = [
  {
    kind: "rust-trunk",
    id: "figcraft",
    name: "FigCraft",
    source: "https://github.com/storytold/figcraft",
    version: "0.20.0",
    revision: "7caa0f2a188a0ce83e7d50562dfff50d81705d20",
    reviewedPatchSha256: "3e37ddad57134cc39c927e5864dfc0f1616a1c50db07bd6ec1c9fc77052d03ad",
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
    reviewedPatchSha256: "22b3ad8861012460954cb47f156b2aa493764cec0ca7acd845b0844ed2ab8a41",
    webDir: "apps/photocraft-web",
    cargoBin: "photocraft-web",
    cargoProfile: "wasm-release",
    cargoFeatures: ["heif"],
    wasmBindgen: "0.2.130",
    minRustMinor: 100,
    fontsSource: "https://github.com/storytold/craft-fonts",
    fontsRevision: "cc9269cd8d8258785dac603fba3122e5d2556795",
    additionalReviewedPatches: [
      {
        name: "Darkroom Layout",
        description:
          "Open on a Mac-style photo editor layout: Layers on the left, tools and Properties on the right, in graphite.",
        sha256: "a49274dec89f3a7c32de9f5487e95bd1f9c9bb0d9c6abb97c3d752917f249bcc",
      },
    ],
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
    reviewedPatchSha256: "435be41446951b7f5a6001eaa02b89704c63d7a545c95d1960834016831b9a82",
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
    reviewedPatchSha256: "20efb4204e767e3bb67b712003367ef8965d416e8ca28de02126b9aff308432c",
    additionalReviewedPatches: [
      {
        name: "Fixed Dark Mode",
        description:
          "Follow Desktop’s theme with a true black canvas, keep images true to color, and show matching hex values in the color picker.",
        sha256: "cf3d62a9ebd63572aa89f46911ba4369303957108a446e9b73776e65179ecd86",
      },
    ],
    webDir: "excalidraw-app",
    nodeMajor: 22,
    yarnVersion: "1.22.22",
    entryMarker: "excalidraw",
    editableRoots: ["excalidraw-app/", "packages/excalidraw/"],
  },
  {
    kind: "node-rollup",
    id: "squoosh",
    name: "Squoosh",
    source: "https://github.com/GoogleChromeLabs/squoosh",
    version: "2.0.0-e8d35e0",
    revision: "e8d35e0fb66eb16eff6fe8fc773eabcbb7128de3",
    reviewedPatchSha256: "0a110750a72e04677a4afab581d30d20a0f0c9c036ea046d1eaa41b0c1b3268b",
    webDir: ".",
    nodeMajor: 22,
    entryMarker: "squoosh",
    editableRoots: ["src/client/", "src/shared/prerendered-app/Intro/"],
  },
  {
    kind: "node-angular",
    id: "super-productivity",
    name: "Super Productivity",
    source: "https://github.com/super-productivity/super-productivity",
    version: "20.3.2",
    revision: "6b023e11b87c2e5087950ac203eea941e4d79ade",
    reviewedPatchSha256: "a2e54a0db132722bb98d3bc1703f63480a10e44d61b3bcadffb291164d85f98c",
    additionalReviewedPatches: [
      {
        name: "All Tasks",
        description:
          "See every task across Inbox, projects and backlog in one filterable master list.",
        sha256: "968e3d506a0742875fb12c54e8b189af58acc323cc51ee49b1aaa3b88159e692",
      },
      {
        name: "Overdue Fresh Start",
        description:
          "Reschedule soft-planned overdue tasks with explicit selection and Undo while leaving deadlines, times, reminders and repeats untouched.",
        sha256: "8f598d5d909fa2ae74c3b04ba59638a56f0a90639a5b585f4bcb17d7fedebaaf",
      },
    ],
    webDir: ".",
    nodeMajor: 22,
    entryMarker: "app-root",
    editableRoots: ["src/"],
  },
  {
    kind: "bun-vite",
    id: "hyperframes",
    name: "HyperFrames",
    source: "https://github.com/heygen-com/hyperframes",
    version: "0.10.42",
    revision: "929059f380980ee733dcf44edc1784ac25eabab1",
    reviewedPatchSha256: "ea197b67574c85b6dd9564946b6cf2d0cee63e241ba0b30409cc005d075b109f",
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
  {
    kind: "pnpm-esbuild",
    id: "posthog",
    name: "PostHog",
    source: "https://github.com/PostHog/posthog",
    version: "2026-12-15",
    revision: "91bf421c3992a75773e7b2a5194978f76b57fa22",
    reviewedPatchSha256: "46c1372b91e722e22ae091ee85e9fcb417f8a1783fa5784082f4e2b80ffe7f44",
    webDir: "frontend",
    nodeMajor: 26,
    pnpmVersion: "11.28.5",
    entryMarker: "root",
    editableRoots: ["frontend/src/", "frontend/build.mjs", "products/dashboards/frontend/"],
    installFilters: ["@posthog/frontend..."],
    build: { program: "node", args: ["build.mjs"] },
    distDir: "dist",
    sparseRules: [
      "/*",
      "!/ee/",
      "!/rust/",
      "!/services/",
      "!/nodejs/",
      "!/terraform/",
      "!/cli/",
      "!/livestream/",
      "!/clickhouse-udfs/",
      "!/funnel-udf/",
      "!/posthog/",
      "!/hog/",
      "!/tools/",
      "!/playwright/",
      "!/docs/*",
      "/docs/onboarding/",
    ],
    workspacePrereqs: [
      { dir: "", filters: ["@posthog/quill...", "@posthog/quill-charts..."] },
      { dir: "common/hogvm/typescript" },
    ],
  },
  {
    kind: "bun-vite",
    id: "opencode",
    name: "OpenCode",
    source: "https://github.com/anomalyco/opencode",
    version: "2.5.1",
    revision: "d98c6c183c72d0f9aa66108721b2a27c04936df2",
    reviewedPatchSha256: "d46b30584fba11790c75df60edf8f8553d63effe0c45d42b67552c61d8a1da86",
    webDir: "packages/app",
    nodeMajor: 22,
    bunVersion: "1.4.5",
    entryMarker: "opencode",
    editableRoots: ["packages/app/src/", "packages/gui-plugins/src/review/"],
    workspacePrereqFilters: [],
  },
  ...(skylineRelease ? [skylineEditorSpec] : []),
  ...(univerStoreEnabled ? [univerEditorSpec] : []),
];

export function editorSourceById(id: string): EditorSourceSpec | undefined {
  return editorSourceSpecs.find((spec) => spec.id === id);
}

export function isSourceEditableEditor(id: string): id is EditorSourceSpec["id"] {
  return editorSourceSpecs.some((spec) => spec.id === id);
}

// Shared by the editable idea and the matching pinned patch when adapting it.
export const editorPatchIntents = {
  figcraft:
    "Dock the tools in a full-width top bar, with layers docked on the left and properties on the right, like classic Figma. Reuse the existing tool actions and flyouts and keep every control reachable. Preserve keyboard shortcuts and allow narrow windows without clipping. Verify that drawing a shape and undoing it still works.",
  photocraft:
    "Let me pin a History state or snapshot and drag a divider over the canvas to compare it with the live image. Align both sides through zoom and pan, including at 200%. Escape should exit comparison without changing history, layers, pixels or selection. Verify that Undo still reverses the last real edit.",
  pdfcraft:
    "In OCR Verify, let me compare a scan’s embedded text with fresh local OCR. Highlight each mismatch without covering the scan. Show both readings side by side and let me keep or replace each region. Apply the selected replacements in one undoable edit. On a synthetic scan, keep one region, replace another, then save and reopen. Check that the image stays intact and search finds each word only once.",
  hyperframes:
    "Add a Narration panel to Studio. Select a sentence to seek to its cue, listen to the original and audition a local audio file. Show the available time and label estimated word timings. Block takes that overlap the next cue, including after an outside edit. Apply the audio and caption together without overwriting other assets or moving neighboring clips. Test Undo and reopen on a sample project. Leave my actual project and the Studio server untouched.",
  opencode:
    "In the review panel, let me mark each file the agent changed as reviewed. Show how many of the changed files I have reviewed. Marking a file moves to the next unreviewed file. Keep my marks for each session across restarts, and clear a file's mark when the agent changes it again. Leave the diff, comments and file tree as they are.",
  squoosh:
    "Let me drop several images into Squoosh to compress them one at a time. Show each thumbnail, original and JPEG sizes, a total, Download, Compare and Remove with Undo. Give duplicate names distinct filenames. Keep successful results available when an image fails, when I leave Compare or when I undo a removal. Leave original files untouched and keep the single-image editor.",
  excalidraw:
    "Add a Code Window tool to the board. Let me paste real code, choose a language, show syntax colors, toggle the three traffic lights, resize the window and double-click to edit. Preserve indentation and the original string. Use stock-readable shapes and bound text. Verify undo, saving and reopening in both editions and vector SVG export with readable code.",
  "super-productivity":
    "Add a Daily Focus 3 cap on the Today list. Let me pin up to 3 top tasks, show X / 3 done progress and collapse the remaining non-urgent queue without deleting anything. Keep urgent and due-today deadline tasks visible even when the queue is collapsed. Persist my picks for the day and verify completing, reopening and toggling Focus 3 off.",
  univer:
    "Add an Ask button that shows the exact cells I selected, then asks one of my local agents about only those cells. Show what will be sent before I press Ask, send nothing until I do, and show the answer in the same window. Verify that closing the window shares nothing and that my sheet is unchanged.",
  posthog:
    "Make dashboards denser so more charts fit on one screen. Use shorter rows and tighter gaps between tiles without changing what a chart shows. Verify that dragging and resizing a tile still work and that the layout returns to stock when the change is off.",
} as const;
