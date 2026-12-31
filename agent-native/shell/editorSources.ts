import { packageForPatch, sourcePackages } from "./sourcePackages.ts";
import { jspaintSource } from "@agent-native/shell/jspaintSource";
import { skylineRelease, skylineSource } from "@agent-native/shell/skylineSource";

export const dbeaverComparePatchSha256 =
  "9c0679df7a823c67ebe8d731db943cda23ba2516b75294eb4df566237263bacb";
export const dbeaverMermaidPatchSha256 =
  "daa1a2b489f76565591b611173532d0bc7dfb4d6afa5c781057f36d60b6dbda1";
export const photoCraftCommentsSha256 =
  "069bcf79c96293c861b58eb0a0a5a1d620fa387399649c490ec42265e71fda8b";
export const splitInboxPatchSha256 =
  "3bfd6cf6e3517aeef7b46b70eb4a12705fbaa97726d8d3c6fa05d96a210198d8";
export const checkRecipientsPatchSha256 =
  "b39a09f5035b9de4429d48a1e3c14539aef5f1442fe69ecf7841223900b7d614";
export const appFlowyMentionsSha256 =
  "fbe58eb78d421ce1d953bf8b7514d27502218289c442727b21c2e2bfadb5ce6f";
export const appFlowyMarkdownSha256 =
  "f8aa82eedfb68e8724a56140454dd56f05ecde3b4b4885a428148eba147d6e66";

/**
 * An app built from source on this Mac and published as its own app bundle.
 * `{profileDir}`, `{appDir}` and `{service}` in build environment values are filled in by Desktop.
 */
export interface NativeApp {
  /** Folder for the source and built editions, beside the other editors. */
  readonly dataDir: string;
  /** Folder for the running app's own data, beside the editor source folder. */
  readonly profileDir: string;
  readonly name: string;
  /** Name of the published bundle and of the executable inside it. */
  readonly executable: string;
  readonly bundleId: string;
  /** Field of the saved edition that records the published executable. */
  readonly hashKey: "mailCraftHash" | "genOfficeHash";
  /** File under `Contents` whose bytes differ between builds. Defaults to the executable. */
  readonly identity?: string;
  readonly build: NativeBuild;
  /** Cargo builds only. Checked-in property list template, relative to the source checkout. */
  readonly infoPlist?: {
    readonly template: string;
    readonly upstreamBundleId: string;
    /** Removed so the private build does not register for the system's files or links. */
    readonly handlers: RegExp;
  };
  /** Cargo builds only. */
  readonly icon?: { readonly from: string; readonly to: string };
  /** The source file every checkout must have, relative to the overridden `webDir`. */
  readonly entryFile: string;
  /** What the first build asks the user to accept. */
  readonly notice: {
    readonly downloadGB: number;
    readonly freeGB: number;
    readonly minutes: number;
  };
  /** Lines of the workspace guide an agent reads before editing. */
  readonly guide: { readonly editing: string; readonly keep: string };
  /** Source fields that differ from the same app's browser build. */
  readonly overrides: {
    readonly webDir: string;
    readonly editableRoots: readonly string[];
    readonly baseOnlyPaths: readonly string[];
  };
}

/** How Desktop turns a source checkout into the app. */
export type NativeBuild = {
  readonly env: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
} & (
  | {
      readonly tool: "cargo";
      readonly args: readonly string[];
      /** Relative to the Cargo target folder. */
      readonly binary: string;
    }
  | {
      /** An npm workspace that electron-builder packages. */
      readonly tool: "electron";
      /** Root package scripts, run in order. */
      readonly scripts: readonly string[];
      /** Folder of the package that electron-builder packages, relative to the checkout. */
      readonly app: string;
    }
);

/** The spec for an app's Mac build: native fields replace those of its browser build. */
export function nativeAppSpec<Spec extends { readonly macApp?: NativeApp }>(spec: Spec): Spec {
  const app = spec.macApp;
  return app ? { ...spec, ...app.overrides, native: app, requiresLocalEdition: true } : spec;
}

interface EditorCapabilities {
  /** Set only on the resolved Mac spec. See `nativeAppSpec`. */
  readonly native?: NativeApp;
  /** How the app is built on a Mac, when that differs from the browser build. */
  readonly macApp?: NativeApp;
  readonly extraExtensions?: readonly string[];
  readonly baseOnlyPaths?: readonly string[];
  readonly isolate?: boolean;
  readonly allowDraft?: boolean;
  readonly requiresLocalEdition?: boolean;
  readonly repairDependencies?: boolean;
  readonly finalize?: "localFonts" | "offlineAssets" | "skyline";
}

const localEdition = {
  isolate: true,
  allowDraft: true,
  requiresLocalEdition: true,
} as const satisfies EditorCapabilities;

export const drawingCapabilities = {
  ...localEdition,
  repairDependencies: true,
  finalize: "localFonts",
} as const satisfies EditorCapabilities;

export interface RustTrunkEditorSourceSpec extends EditorCapabilities {
  readonly kind: "rust-trunk";
  readonly id:
    | "figcraft"
    | "photocraft"
    | "pdfcraft"
    | "designcraft"
    | "cadcraft"
    | "materialcraft"
    | "effectcraft"
    | "gridcraft"
    | "deckcraft"
    | "wordcraft"
    | "notecraft"
    | "mailcraft"
    | "vectorcraft"
    | "lightcraft"
    | "filmcraft"
    | "soundcraft"
    | "solidcraft"
    | "texturecraft";
  readonly name: string;
  readonly source: string;
  readonly version: string;
  readonly revision: string;
  readonly webDir: string;
  readonly cargoBin: string;
  readonly cargoProfile: string;
  readonly cargoFeatures?: readonly string[];
  /** Defaults to `trunk build`. `xtask-web` runs the repository's own `cargo xtask web --dev` bundler. */
  readonly build?: "xtask-web";
  readonly wasmBindgen: "0.2.129" | "0.2.130";
  readonly minRustMinor: number;
  /** Its build scripts link Apple's own libraries, which the bundled linker does not have. */
  readonly needsAppleTools?: true;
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

interface YarnWorkspaceEditorSourceSpec extends Omit<
  NodeViteEditorSourceSpec,
  "id" | "kind" | "yarnVersion"
> {
  readonly kind: "yarn-workspace";
  readonly id: "actual-budget" | "affine";
  readonly sparseRules?: readonly string[];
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
  readonly id: "hyperframes" | "opencode" | "openpencil";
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
  readonly nodeMajor: 26 | 24;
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
  readonly id: "univer" | "openslide" | "pireel";
}

interface PnpmNextEditorSourceSpec extends PnpmWorkspaceEditorSourceSpec {
  readonly kind: "pnpm-next";
  readonly id: "opendesign";
}

export type PnpmEditorSourceSpec =
  | PnpmEsbuildEditorSourceSpec
  | PnpmViteEditorSourceSpec
  | PnpmNextEditorSourceSpec;

export const isPnpmEditorSource = (spec: { readonly kind: string }): spec is PnpmEditorSourceSpec =>
  spec.kind === "pnpm-esbuild" || spec.kind === "pnpm-vite" || spec.kind === "pnpm-next";

// Skyline is built from a scratch checkout with npm and Vite. Its brand files and the reviewed
// base patches ship with the app under `modsDir`; `baseOnlyPaths` may change in a base patch only.
export interface NpmViteEditorSourceSpec extends EditorCapabilities {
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

// Apps whose production build release CI publishes as stock. Get checks for it before
// anything else, including when optional extensions make Get open the app first.
export const releaseStockApps: ReadonlySet<string> = new Set([
  "squoosh",
  "super-productivity",
  "posthog",
]);

export interface EditorStockPin {
  readonly url: string;
  readonly size: number;
  readonly sha256: string;
}

interface StandaloneNextSourceSpec {
  readonly kind: "npm-next-standalone";
  readonly id: "presenton";
  readonly name: string;
  readonly source: string;
  readonly version: string;
  readonly revision: string;
  readonly webDir: string;
  readonly nodeMajor: 24;
  readonly nodeMinMinor: number;
  readonly editableRoots: readonly string[];
  readonly baseOnlyPaths: readonly string[];
}

export interface NpmWasmEditorSourceSpec extends Omit<
  NodeViteEditorSourceSpec,
  "kind" | "id" | "nodeMajor" | "yarnVersion"
> {
  readonly kind: "npm-wasm";
  readonly id: "opendaw";
  readonly nodeMajor: 23;
}

export interface StaticEditorSourceSpec {
  readonly kind: "static";
  readonly id: "jspaint";
  readonly name: string;
  readonly source: string;
  readonly version: string;
  readonly revision: string;
  readonly webDir: string;
  readonly files: readonly string[];
  readonly entryMarker: string;
  readonly editableRoots: readonly string[];
}

export interface NpmElectronEditorSourceSpec {
  readonly kind: "npm-electron";
  readonly id: "genoffice";
  readonly name: string;
  readonly source: string;
  readonly version: string;
  readonly revision: string;
  readonly webDir: string;
  readonly nodeMajor: 22;
  readonly minRustMinor: number;
  readonly needsAppleTools: true;
  readonly editableRoots: readonly string[];
}

export type EditorSourceSpec = (
  | StandaloneNextSourceSpec
  | RustTrunkEditorSourceSpec
  | NodeViteEditorSourceSpec
  | YarnWorkspaceEditorSourceSpec
  | NodeRollupEditorSourceSpec
  | NodeAngularEditorSourceSpec
  | BunViteEditorSourceSpec
  | NpmWasmEditorSourceSpec
  | PnpmEditorSourceSpec
  | NpmViteEditorSourceSpec
  | StaticEditorSourceSpec
  | NpmElectronEditorSourceSpec
) &
  EditorCapabilities & {
    // A production build of the pinned source, published by release CI and fetched on Get.
    // Set only once the archive is published at url; until then Get builds from source.
    readonly stock?: EditorStockPin;
    readonly reviewedPatchSha256?: string;
    // Digests of earlier releases of the primary reviewed patch. An install of one is offered an Update.
    readonly previousReviewedPatchSha256?: readonly string[];
    readonly additionalReviewedPatches?: readonly {
      readonly name: string;
      readonly description: string;
      readonly sha256: string;
      readonly previousPatchIds?: readonly string[];
    }[];
    /** Retired mods kept only so existing installs can inspect and remove them cleanly. */
    readonly retiredReviewedPatches?: readonly {
      readonly name: string;
      readonly description: string;
      readonly sha256: string;
      readonly previousPatchIds?: readonly string[];
      /** True once the bundled base patches replace this retired mod and should drop it on upgrade. */
      readonly supersededByBase?: true;
    }[];
  };

export const skylineEditorSpec: NpmViteEditorSourceSpec = {
  kind: "npm-vite",
  finalize: "skyline",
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

export const univerFormulaHelperSha256 =
  "bcce61c65082b90a82d7eea6c2844767278bd030ef92e71f87acb27e55992086";

function mergePreviousPatchIds(
  explicit: readonly string[] | undefined,
  packaged: readonly string[] | undefined,
): readonly string[] | undefined {
  if (!packaged?.length) return explicit;
  const existing = new Set(explicit ?? []);
  const additions = packaged.filter((digest) => !existing.has(digest));
  if (additions.length === 0) return explicit;
  return [...(explicit ?? []), ...additions];
}

function packagePreviousIds(
  app: string,
  digest: string | undefined,
): readonly string[] | undefined {
  if (!digest) return undefined;
  const pkg = packageForPatch(app, digest);
  return pkg && "previousPatchIds" in pkg ? pkg.previousPatchIds : undefined;
}

export function withPackagedPreviousIds<T extends EditorSourceSpec>(spec: T): T {
  const previousReviewedPatchSha256 = mergePreviousPatchIds(
    spec.previousReviewedPatchSha256,
    packagePreviousIds(spec.id, spec.reviewedPatchSha256),
  );
  let extrasChanged = false;
  const additionalReviewedPatches = spec.additionalReviewedPatches?.map((patch) => {
    const previousPatchIds = mergePreviousPatchIds(
      patch.previousPatchIds,
      packagePreviousIds(spec.id, patch.sha256),
    );
    if (previousPatchIds === patch.previousPatchIds) return patch;
    extrasChanged = true;
    return { ...patch, previousPatchIds };
  });
  if (previousReviewedPatchSha256 === spec.previousReviewedPatchSha256 && !extrasChanged) {
    return spec;
  }
  return {
    ...spec,
    ...(previousReviewedPatchSha256 ? { previousReviewedPatchSha256 } : {}),
    ...(additionalReviewedPatches ? { additionalReviewedPatches } : {}),
  };
}

export const univerEditorSpec: PnpmViteEditorSourceSpec & EditorSourceSpec =
  withPackagedPreviousIds({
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
    build: {
      program: "pnpm",
      args: ["exec", "vite", "build", "--base", "./", "--sourcemap", "false"],
    },
    distDir: "dist",
    reviewedPatchSha256: "73bf9d8d269209e6954c644e95f447b11c670e11e05442c383a8bab806fa37d5",
    additionalReviewedPatches: [
      {
        name: "Formula Helper",
        description:
          "Search everyday formulas and add one below your selected cells, filled in for you. It never reads what is in your cells.",
        sha256: univerFormulaHelperSha256,
      },
      {
        name: sourcePackages["univer-formula-auditor"].manifest.title,
        description: sourcePackages["univer-formula-auditor"].manifest.description,
        sha256: sourcePackages["univer-formula-auditor"].patchId,
        previousPatchIds: sourcePackages["univer-formula-auditor"].previousPatchIds,
      },
      {
        name: sourcePackages["univer-unpivot-columns"].manifest.title,
        description: sourcePackages["univer-unpivot-columns"].manifest.description,
        sha256: sourcePackages["univer-unpivot-columns"].patchId,
      },
      {
        name: sourcePackages["univer-match-names"].manifest.title,
        description: sourcePackages["univer-match-names"].manifest.description,
        sha256: sourcePackages["univer-match-names"].patchId,
      },
      {
        name: sourcePackages["univer-agent-mentions"].manifest.title,
        description: sourcePackages["univer-agent-mentions"].manifest.description,
        sha256: sourcePackages["univer-agent-mentions"].patchId,
      },
      {
        name: sourcePackages["univer-compare-sheets"].manifest.title,
        description: sourcePackages["univer-compare-sheets"].manifest.description,
        sha256: sourcePackages["univer-compare-sheets"].patchId,
      },
      {
        name: sourcePackages["univer-split-rows"].manifest.title,
        description: sourcePackages["univer-split-rows"].manifest.description,
        sha256: sourcePackages["univer-split-rows"].patchId,
      },
      {
        name: sourcePackages["univer-quick-pivot"].manifest.title,
        description: sourcePackages["univer-quick-pivot"].manifest.description,
        sha256: sourcePackages["univer-quick-pivot"].patchId,
      },
      {
        name: sourcePackages["univer-keep-latest"].manifest.title,
        description: sourcePackages["univer-keep-latest"].manifest.description,
        sha256: sourcePackages["univer-keep-latest"].patchId,
        previousPatchIds: sourcePackages["univer-keep-latest"].previousPatchIds,
      },
      {
        name: sourcePackages["univer-highlight-duplicates"].manifest.title,
        description: sourcePackages["univer-highlight-duplicates"].manifest.description,
        sha256: sourcePackages["univer-highlight-duplicates"].patchId,
      },
    ],
  });

const rawEditorSourceSpecs: readonly EditorSourceSpec[] = [
  {
    ...localEdition,
    kind: "yarn-workspace",
    id: "affine",
    name: "AFFiNE",
    source: "https://github.com/toeverything/AFFiNE",
    // These two are under AFFiNE's Enterprise Edition license and the web build needs neither.
    sparseRules: ["/*", "!/packages/backend/", "!/packages/common/native/"],
    version: "0.27.5",
    revision: "c74befc12203a9655b3317c75fb497005a045254",
    reviewedPatchSha256: sourcePackages["affine-export-markdown"].patchId,
    additionalReviewedPatches: [
      {
        name: sourcePackages["affine-reminders"].manifest.title,
        description: sourcePackages["affine-reminders"].manifest.description,
        sha256: sourcePackages["affine-reminders"].patchId,
      },
    ],
    webDir: "packages/frontend/apps/web",
    nodeMajor: 22,
    entryMarker: "AFFiNE",
    editableRoots: ["packages/frontend/", "blocksuite/"],
  },
  {
    ...localEdition,
    kind: "yarn-workspace",
    id: "actual-budget",
    name: "Actual Budget",
    source: "https://github.com/actualbudget/actual",
    version: "26.12.0",
    revision: "50f3cd0c43cf728ea6d3902bc0b71db97b7cd237",
    reviewedPatchSha256: sourcePackages["actual-budget-check-balances"].patchId,
    additionalReviewedPatches: [
      {
        name: sourcePackages["actual-budget-find-repeats"].manifest.title,
        description: sourcePackages["actual-budget-find-repeats"].manifest.description,
        sha256: sourcePackages["actual-budget-find-repeats"].patchId,
      },
    ],
    webDir: "packages/desktop-client",
    nodeMajor: 22,
    entryMarker: 'id="root"',
    editableRoots: ["packages/desktop-client/src/"],
  },
  {
    ...localEdition,
    kind: "npm-wasm",
    id: "opendaw",
    name: "openDAW",
    source: "https://github.com/andremichelle/openDAW",
    version: "0.5.2",
    revision: "8984bf5adf302d12e2da3a00200fc24e086d946e",
    reviewedPatchSha256: sourcePackages["opendaw-strip-silence"].patchId,
    additionalReviewedPatches: [
      {
        name: sourcePackages["opendaw-select-alternates"].manifest.title,
        description: sourcePackages["opendaw-select-alternates"].manifest.description,
        sha256: sourcePackages["opendaw-select-alternates"].patchId,
      },
    ],
    webDir: "packages/app/studio",
    nodeMajor: 23,
    entryMarker: "openDAW Studio",
    editableRoots: ["packages/app/studio/src/"],
    extraExtensions: [".sass"],
    baseOnlyPaths: [
      "packages/app/studio/src/boot.ts",
      "packages/lib/dom/src/css-utils.ts",
      "packages/lib/dom/src/files.ts",
    ],
  },
  {
    kind: "rust-trunk",
    id: "figcraft",
    name: "FigCraft",
    source: "https://github.com/storytold/figcraft",
    version: "0.20.0",
    revision: "7caa0f2a188a0ce83e7d50562dfff50d81705d20",
    reviewedPatchSha256: sourcePackages["figcraft-classic"].patchId,
    previousReviewedPatchSha256: sourcePackages["figcraft-classic"].previousPatchIds,
    additionalReviewedPatches: [
      {
        name: "Pinned Swatches",
        description: sourcePackages["figcraft-swatch-pinning"].manifest.description,
        sha256: sourcePackages["figcraft-swatch-pinning"].patchId,
        previousPatchIds: sourcePackages["figcraft-swatch-pinning"].previousPatchIds,
      },
      {
        name: sourcePackages["figcraft-export-presets"].manifest.title,
        description: sourcePackages["figcraft-export-presets"].manifest.description,
        sha256: sourcePackages["figcraft-export-presets"].patchId,
        previousPatchIds: sourcePackages["figcraft-export-presets"].previousPatchIds,
      },
      {
        name: "PDF page order",
        description: sourcePackages["figcraft-pdf-page-order"].manifest.description,
        sha256: sourcePackages["figcraft-pdf-page-order"].patchId,
      },
      {
        name: "Merge shades",
        description: sourcePackages["figcraft-merge-shades"].manifest.description,
        sha256: sourcePackages["figcraft-merge-shades"].patchId,
      },
      {
        name: "Compare gaps",
        description: sourcePackages["figcraft-compare-gaps"].manifest.description,
        sha256: sourcePackages["figcraft-compare-gaps"].patchId,
      },
      {
        name: "Stress test text",
        description: sourcePackages["figcraft-stress-test-text"].manifest.description,
        sha256: sourcePackages["figcraft-stress-test-text"].patchId,
        previousPatchIds: sourcePackages["figcraft-stress-test-text"].previousPatchIds,
      },
      {
        name: sourcePackages["figcraft-simulate-colorblindness"].manifest.title,
        description: sourcePackages["figcraft-simulate-colorblindness"].manifest.description,
        sha256: sourcePackages["figcraft-simulate-colorblindness"].patchId,
      },
      {
        name: sourcePackages["figcraft-check-tap-zones"].manifest.title,
        description: sourcePackages["figcraft-check-tap-zones"].manifest.description,
        sha256: sourcePackages["figcraft-check-tap-zones"].patchId,
        previousPatchIds: sourcePackages["figcraft-check-tap-zones"].previousPatchIds,
      },
      {
        name: sourcePackages["figcraft-explode-layers"].manifest.title,
        description: sourcePackages["figcraft-explode-layers"].manifest.description,
        sha256: sourcePackages["figcraft-explode-layers"].patchId,
        previousPatchIds: sourcePackages["figcraft-explode-layers"].previousPatchIds,
      },
    ],
    webDir: "apps/figcraft-web",
    cargoBin: "figcraft-web",
    cargoProfile: "web-release",
    wasmBindgen: "0.2.129",
    minRustMinor: 95,
    fontsSource: "https://github.com/storytold/craft-fonts",
    fontsRevision: "24784f1552471dad877558495d2f3acfc50430c5",
    canvasId: "figcraft_canvas",
    baseOnlyPaths: ["crates/ui-egui/locales/en.toml"],
    editableRoots: ["apps/figcraft-web/", "crates/"],
  },
  {
    kind: "rust-trunk",
    id: "photocraft",
    name: "PhotoCraft",
    source: "https://github.com/storytold/photocraft",
    version: "0.24.6",
    revision: "3d66f4ef4448acd3ff969884df052d4b8cacf2f7",
    reviewedPatchSha256: sourcePackages["photocraft-history"].patchId,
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
          "Edge-to-edge canvas under a compact dark header, floating frosted Layers and Color Adjustments cards, and a separate far-right tool rail.",
        sha256: "d99e8de53e5d3501c0e22d0535c591f5b45d1f33977a8bb1758048b35026bf7e",
        previousPatchIds: [
          "a49274dec89f3a7c32de9f5487e95bd1f9c9bb0d9c6abb97c3d752917f249bcc",
          "98c30fb15574181e9e13890ef74938d3351b0ab890467ecbea43528047e57d81",
          "26d6f74768db936f0689cdcc5faeda1ca44d6e15edfea6b02cc91e0defaf9606",
          "6b6e4f1a4538a1d0352a1af85724a1191f608b3443d7bc4f82927f112a860cf4",
          "0f623def90cec591777470524e8c3c1876a0da2f9cb6178bac42efe303e54729",
          "ba3550b99850438fc8c00ebf0ae41ba035b07a67be2d74eff78221f603653e7b",
        ],
      },
      {
        name: sourcePackages["photocraft-separate-texture"].manifest.title,
        description: sourcePackages["photocraft-separate-texture"].manifest.description,
        sha256: sourcePackages["photocraft-separate-texture"].patchId,
      },
      {
        name: sourcePackages["photocraft-layer-names"].manifest.title,
        description: sourcePackages["photocraft-layer-names"].manifest.description,
        sha256: sourcePackages["photocraft-layer-names"].patchId,
      },
      {
        name: sourcePackages["photocraft-check-fringes"].manifest.title,
        description: sourcePackages["photocraft-check-fringes"].manifest.description,
        sha256: sourcePackages["photocraft-check-fringes"].patchId,
      },
      {
        name: sourcePackages["photocraft-smooth-brush"].manifest.title,
        description: sourcePackages["photocraft-smooth-brush"].manifest.description,
        sha256: sourcePackages["photocraft-smooth-brush"].patchId,
      },
      {
        name: sourcePackages["photocraft-keep-the-warp"].manifest.title,
        description: sourcePackages["photocraft-keep-the-warp"].manifest.description,
        sha256: sourcePackages["photocraft-keep-the-warp"].patchId,
      },
      {
        name: sourcePackages["photocraft-clean-cutout"].manifest.title,
        description: sourcePackages["photocraft-clean-cutout"].manifest.description,
        sha256: sourcePackages["photocraft-clean-cutout"].patchId,
      },
    ],
    canvasId: "photocraft_canvas",
    baseOnlyPaths: [
      "apps/photocraft-web/Cargo.toml",
      "crates/engine/tests/global_state/memory_gate.rs",
    ],
    editableRoots: ["apps/photocraft-web/", "crates/"],
  },
  {
    kind: "rust-trunk",
    id: "pdfcraft",
    name: "PdfCraft",
    source: "https://github.com/storytold/pdfcraft",
    version: "0.23.2",
    revision: "1955e5635f37405e001a086eb00f06762d3296a7",
    reviewedPatchSha256: sourcePackages["pdfcraft-ocr"].patchId,
    previousReviewedPatchSha256: sourcePackages["pdfcraft-ocr"].previousPatchIds,
    additionalReviewedPatches: [
      {
        name: sourcePackages["pdfcraft-agent-mentions"].manifest.title,
        description: sourcePackages["pdfcraft-agent-mentions"].manifest.description,
        sha256: sourcePackages["pdfcraft-agent-mentions"].patchId,
      },
      {
        name: sourcePackages["pdfcraft-find-blanks"].manifest.title,
        description: sourcePackages["pdfcraft-find-blanks"].manifest.description,
        sha256: sourcePackages["pdfcraft-find-blanks"].patchId,
      },
      {
        name: sourcePackages["pdfcraft-find-duplicates"].manifest.title,
        description: sourcePackages["pdfcraft-find-duplicates"].manifest.description,
        sha256: sourcePackages["pdfcraft-find-duplicates"].patchId,
      },
      {
        name: sourcePackages["pdfcraft-interleave-scans"].manifest.title,
        description: sourcePackages["pdfcraft-interleave-scans"].manifest.description,
        sha256: sourcePackages["pdfcraft-interleave-scans"].patchId,
        previousPatchIds: sourcePackages["pdfcraft-interleave-scans"].previousPatchIds,
      },
      {
        name: sourcePackages["pdfcraft-split-spreads"].manifest.title,
        description: sourcePackages["pdfcraft-split-spreads"].manifest.description,
        sha256: sourcePackages["pdfcraft-split-spreads"].patchId,
      },
    ],
    webDir: "apps/pdfcraft-web",
    cargoBin: "pdfcraft-web",
    cargoProfile: "release",
    wasmBindgen: "0.2.129",
    minRustMinor: 95,
    needsAppleTools: true,
    fontsSource: "https://github.com/storytold/craft-fonts",
    fontsRevision: "b076417b5880bd4154bd22f00695b1d28c6bea83",
    canvasId: "pdfcraft",
    editableRoots: ["apps/pdfcraft-web/", "crates/"],
  },
  {
    kind: "rust-trunk",
    id: "deckcraft",
    name: "DeckCraft",
    source: "https://github.com/storytold/deckcraft",
    version: "0.20.0",
    revision: "99f845c691382f9d6e38d224cd19b617ac49096d",
    reviewedPatchSha256: sourcePackages["deckcraft-estimate-pacing"].patchId,
    additionalReviewedPatches: [
      {
        name: sourcePackages["deckcraft-flag-overflow"].manifest.title,
        description: sourcePackages["deckcraft-flag-overflow"].manifest.description,
        sha256: sourcePackages["deckcraft-flag-overflow"].patchId,
        previousPatchIds: sourcePackages["deckcraft-flag-overflow"].previousPatchIds,
      },
    ],
    webDir: "apps/deckcraft-web",
    cargoBin: "deckcraft-web",
    cargoProfile: "release",
    wasmBindgen: "0.2.129",
    minRustMinor: 95,
    fontsSource: "https://github.com/storytold/craft-fonts",
    fontsRevision: "37827adc41fd165f9a9234ac40f94dbad353aa69",
    canvasId: "deckcraft_canvas",
    baseOnlyPaths: ["Cargo.lock", "apps/deckcraft-web/Cargo.toml", "crates/pdf/Cargo.toml"],
    editableRoots: ["apps/deckcraft-web/", "crates/"],
  },
  {
    kind: "rust-trunk",
    id: "wordcraft",
    name: "WordCraft",
    source: "https://github.com/storytold/wordcraft",
    version: "0.21.0",
    revision: "261c6192c03d90fe6de6ca2ccd4beae37f865159",
    reviewedPatchSha256: sourcePackages["wordcraft-find-repeats"].patchId,
    additionalReviewedPatches: [
      {
        name: sourcePackages["wordcraft-check-acronyms"].manifest.title,
        description: sourcePackages["wordcraft-check-acronyms"].manifest.description,
        sha256: sourcePackages["wordcraft-check-acronyms"].patchId,
        previousPatchIds: sourcePackages["wordcraft-check-acronyms"].previousPatchIds,
      },
    ],
    webDir: "apps/wordcraft-web",
    cargoBin: "wordcraft-web",
    cargoProfile: "release",
    wasmBindgen: "0.2.129",
    minRustMinor: 95,
    fontsSource: "https://github.com/storytold/craft-fonts",
    fontsRevision: "b076417b5880bd4154bd22f00695b1d28c6bea83",
    canvasId: "wordcraft_canvas",
    editableRoots: ["apps/wordcraft-web/", "crates/"],
  },
  {
    kind: "rust-trunk",
    id: "designcraft",
    name: "DesignCraft",
    source: "https://github.com/storytold/designcraft",
    version: "0.22.0",
    revision: "d1cedf0989c950dabd1204e6e343b40510f42feb",
    reviewedPatchSha256: sourcePackages["designcraft-size-cover"].patchId,
    additionalReviewedPatches: [
      {
        name: sourcePackages["designcraft-weigh-copies"].manifest.title,
        description: sourcePackages["designcraft-weigh-copies"].manifest.description,
        sha256: sourcePackages["designcraft-weigh-copies"].patchId,
      },
    ],
    webDir: "apps/designcraft-web",
    cargoBin: "designcraft-web",
    cargoProfile: "release",
    wasmBindgen: "0.2.129",
    minRustMinor: 95,
    fontsSource: "https://github.com/storytold/craft-fonts",
    fontsRevision: "b076417b5880bd4154bd22f00695b1d28c6bea83",
    canvasId: "designcraft_canvas",
    editableRoots: ["apps/designcraft-web/", "crates/"],
  },
  {
    kind: "rust-trunk",
    id: "cadcraft",
    name: "CADCraft",
    source: "https://github.com/storytold/cadcraft",
    version: "0.21.0",
    revision: "8c0f7658a3cadea9c9b303bd1cc80b5108328bc6",
    reviewedPatchSha256: sourcePackages["cadcraft-total-paths"].patchId,
    additionalReviewedPatches: [
      {
        name: sourcePackages["cadcraft-group-circles"].manifest.title,
        description: sourcePackages["cadcraft-group-circles"].manifest.description,
        sha256: sourcePackages["cadcraft-group-circles"].patchId,
      },
    ],
    webDir: "apps/cadcraft-web",
    cargoBin: "cadcraft-web",
    cargoProfile: "release",
    wasmBindgen: "0.2.129",
    minRustMinor: 95,
    fontsSource: "https://github.com/storytold/craft-fonts",
    fontsRevision: "b076417b5880bd4154bd22f00695b1d28c6bea83",
    canvasId: "cadcraft_canvas",
    editableRoots: ["apps/cadcraft-web/", "crates/"],
  },
  {
    kind: "rust-trunk",
    id: "filmcraft",
    name: "FilmCraft",
    source: "https://github.com/storytold/filmcraft",
    version: "0.21.1",
    revision: "b2853f13f27f3bafdaf96666f9c5f121bf98f7df",
    reviewedPatchSha256: sourcePackages["filmcraft-copy-chapters"].patchId,
    additionalReviewedPatches: [
      {
        name: sourcePackages["filmcraft-zoom-clicks"].manifest.title,
        description: sourcePackages["filmcraft-zoom-clicks"].manifest.description,
        sha256: sourcePackages["filmcraft-zoom-clicks"].patchId,
      },
    ],
    webDir: "apps/filmcraft-web/web",
    cargoBin: "filmcraft-web",
    cargoProfile: "debug",
    wasmBindgen: "0.2.129",
    minRustMinor: 95,
    fontsSource: "https://github.com/storytold/craft-fonts",
    fontsRevision: "b076417b5880bd4154bd22f00695b1d28c6bea83",
    canvasId: "filmcraft_canvas",
    baseOnlyPaths: [
      "Cargo.toml",
      "crates/codecs/Cargo.toml",
      "apps/filmcraft-web/src/import.rs",
      "apps/filmcraft-web/src/download_pacing.rs",
      "apps/filmcraft-web/src/fs.rs",
      "apps/filmcraft-web/src/webcodecs.rs",
      "apps/filmcraft-web/tests/it/download_pacing.rs",
      "crates/interchange/tests/it/uncarried_clips.rs",
      "crates/ui-egui/tests/it/clip_dialogs_ui.rs",
    ],
    editableRoots: ["apps/filmcraft-web/", "crates/"],
  },
  {
    kind: "rust-trunk",
    id: "soundcraft",
    name: "SoundCraft",
    source: "https://github.com/storytold/soundcraft",
    version: "0.21.0",
    revision: "8e700934fd37f74377b21d8625329ac517012e54",
    reviewedPatchSha256: sourcePackages["soundcraft-select-alternates"].patchId,
    additionalReviewedPatches: [
      {
        name: sourcePackages["soundcraft-strum-chords"].manifest.title,
        description: sourcePackages["soundcraft-strum-chords"].manifest.description,
        sha256: sourcePackages["soundcraft-strum-chords"].patchId,
      },
    ],
    webDir: "apps/soundcraft-web",
    cargoBin: "soundcraft-web",
    cargoProfile: "debug",
    wasmBindgen: "0.2.129",
    minRustMinor: 95,
    fontsSource: "https://github.com/storytold/craft-fonts",
    fontsRevision: "cc9269cd8d8258785dac603fba3122e5d2556795",
    canvasId: "soundcraft_canvas",
    editableRoots: ["apps/soundcraft-web/", "crates/"],
  },
  {
    kind: "rust-trunk",
    id: "materialcraft",
    name: "MaterialCraft",
    source: "https://github.com/storytold/materialcraft",
    version: "0.5.0",
    revision: "c913d46dd0d04061be13b885212dc366e6a89123",
    reviewedPatchSha256: sourcePackages["materialcraft-find-dead-ends"].patchId,
    additionalReviewedPatches: [
      {
        name: sourcePackages["materialcraft-trace-impact"].manifest.title,
        description: sourcePackages["materialcraft-trace-impact"].manifest.description,
        sha256: sourcePackages["materialcraft-trace-impact"].patchId,
      },
    ],
    webDir: "apps/materialcraft-web",
    cargoBin: "materialcraft-web",
    cargoProfile: "wasm-release",
    wasmBindgen: "0.2.130",
    minRustMinor: 95,
    fontsSource: "https://github.com/storytold/craft-fonts",
    fontsRevision: "c1db6d1a8ed772191241c3d185e2104be84d8691",
    canvasId: "materialcraft_canvas",
    editableRoots: ["apps/materialcraft-web/", "crates/"],
  },
  {
    kind: "rust-trunk",
    id: "effectcraft",
    name: "EffectCraft",
    source: "https://github.com/storytold/effectcraft",
    version: "0.26.0",
    revision: "c9339144c4ed1c5fc58292273b1c2c81c6116b58",
    reviewedPatchSha256: sourcePackages["effectcraft-find-gaps"].patchId,
    additionalReviewedPatches: [
      {
        name: sourcePackages["effectcraft-find-busy-frames"].manifest.title,
        description: sourcePackages["effectcraft-find-busy-frames"].manifest.description,
        sha256: sourcePackages["effectcraft-find-busy-frames"].patchId,
      },
    ],
    webDir: "apps/effectcraft-web/web",
    cargoBin: "effectcraft-web",
    cargoProfile: "release",
    wasmBindgen: "0.2.129",
    minRustMinor: 95,
    needsAppleTools: true,
    fontsSource: "https://github.com/storytold/craft-fonts",
    fontsRevision: "b076417b5880bd4154bd22f00695b1d28c6bea83",
    canvasId: "effectcraft_canvas",
    baseOnlyPaths: [
      "Cargo.lock",
      "crates/export/Cargo.toml",
      "apps/effectcraft-web/src/app.rs",
      "apps/effectcraft-web/src/files.rs",
    ],
    editableRoots: ["apps/effectcraft-web/", "crates/"],
  },
  {
    kind: "rust-trunk",
    id: "gridcraft",
    name: "GridCraft",
    source: "https://github.com/storytold/gridcraft",
    version: "0.20.0",
    revision: "fc9fd456b70041e7beced6d295085b83349c3ea3",
    reviewedPatchSha256: sourcePackages["gridcraft-unpivot-columns"].patchId,
    previousReviewedPatchSha256: sourcePackages["gridcraft-unpivot-columns"].previousPatchIds,
    additionalReviewedPatches: [
      {
        name: sourcePackages["gridcraft-compare-sheets"].manifest.title,
        description: sourcePackages["gridcraft-compare-sheets"].manifest.description,
        sha256: sourcePackages["gridcraft-compare-sheets"].patchId,
      },
    ],
    webDir: "apps/gridcraft-web",
    cargoBin: "gridcraft-web",
    cargoProfile: "release",
    wasmBindgen: "0.2.129",
    minRustMinor: 95,
    needsAppleTools: true,
    fontsSource: "https://github.com/storytold/craft-fonts",
    fontsRevision: "b076417b5880bd4154bd22f00695b1d28c6bea83",
    canvasId: "gridcraft_canvas",
    baseOnlyPaths: [
      "crates/ui-egui/tests/doc_windows.rs",
      "crates/ui-egui/tests/it/clipboard.rs",
      "crates/ui-egui/tests/it/file_menu.rs",
      "crates/ui-egui/tests/it/keys_in_one_update.rs",
      "crates/ui-egui/tests/it/macro_editor.rs",
      "crates/ui-egui/tests/it/main.rs",
    ],
    editableRoots: ["apps/gridcraft-web/", "crates/"],
  },
  {
    kind: "rust-trunk",
    id: "notecraft",
    name: "NoteCraft",
    source: "https://github.com/AlienTechSoftware/notecraft",
    version: "0.0.42",
    revision: "54e9c1ff76c9c4844569d90e18003cf6104edfe5",
    reviewedPatchSha256: sourcePackages["notecraft-show-backlinks"].patchId,
    additionalReviewedPatches: [
      {
        name: sourcePackages["notecraft-find-broken-links"].manifest.title,
        description: sourcePackages["notecraft-find-broken-links"].manifest.description,
        sha256: sourcePackages["notecraft-find-broken-links"].patchId,
        previousPatchIds: sourcePackages["notecraft-find-broken-links"].previousPatchIds,
      },
    ],
    webDir: "apps/notecraft-web",
    cargoBin: "notecraft-web",
    cargoProfile: "release",
    wasmBindgen: "0.2.129",
    minRustMinor: 95,
    fontsSource: "https://github.com/storytold/craft-fonts",
    fontsRevision: "b076417b5880bd4154bd22f00695b1d28c6bea83",
    canvasId: "notecraft_canvas",
    editableRoots: ["apps/notecraft-web/", "crates/"],
    baseOnlyPaths: [
      "Cargo.lock",
      "Cargo.toml",
      "apps/notecraft-web/Cargo.toml",
      "apps/notecraft-web/Trunk.toml",
      "crates/model/Cargo.toml",
      "crates/ocr/Cargo.toml",
      "crates/ui-egui/Cargo.toml",
      "rust-toolchain.toml",
      "vendor/eframe/src/web/events.rs",
      "vendor/eframe/src/web/input.rs",
    ],
  },
  {
    kind: "rust-trunk",
    id: "mailcraft",
    name: "MailCraft",
    source: "https://github.com/UCSLabs/mailcraft",
    version: "0.19.0",
    revision: "04be4d35179ec6f015729dfd952b5d5ad43f08c3",
    reviewedPatchSha256: sourcePackages["mailcraft-split-inbox"].patchId,
    additionalReviewedPatches: [
      {
        name: sourcePackages["mailcraft-check-audience"].manifest.title,
        description: sourcePackages["mailcraft-check-audience"].manifest.description,
        sha256: sourcePackages["mailcraft-check-audience"].patchId,
        previousPatchIds: sourcePackages["mailcraft-check-audience"].previousPatchIds,
      },
    ],
    webDir: "apps/mailcraft-web",
    cargoBin: "mailcraft-web",
    needsAppleTools: true,
    cargoProfile: "release",
    wasmBindgen: "0.2.129",
    minRustMinor: 95,
    fontsSource: "https://github.com/storytold/craft-fonts",
    fontsRevision: "b076417b5880bd4154bd22f00695b1d28c6bea83",
    canvasId: "mailcraft_canvas",
    editableRoots: ["apps/mailcraft-web/", "crates/"],
    macApp: {
      dataDir: "mailcraft-mac",
      profileDir: "mailcraft",
      name: "MailCraft",
      executable: "MailCraft",
      bundleId: "com.agentnative.mailcraft.edition",
      hashKey: "mailCraftHash",
      build: {
        tool: "cargo",
        args: ["build", "--release", "--locked", "-p", "mailcraft"],
        binary: "release/mailcraft",
        env: {
          MAILCRAFT_EDITION_ROOT: "{profileDir}",
          MAILCRAFT_APP_DIR: "{appDir}",
          MAILCRAFT_KEYCHAIN_SERVICE: "{service}",
          MACOSX_DEPLOYMENT_TARGET: "11.0",
        },
        timeoutMs: 3_600_000,
      },
      infoPlist: {
        template: "packaging/macos/Info.plist.in",
        upstreamBundleId: "io.github.billsecond.mailcraft",
        handlers: /<!-- Files MailCraft opens:[\s\S]*?(?=<\/dict>\s*<\/plist>)/,
      },
      icon: { from: "assets/app-icon/mailcraft.icns", to: "MailCraft.icns" },
      entryFile: "main.rs",
      notice: { downloadGB: 2, freeGB: 11, minutes: 40 },
      guide: {
        editing: "You are editing upstream Rust for the macOS app.",
        keep: "- Keep the native mailbox and sign-in behavior intact.",
      },
      overrides: {
        webDir: "apps/mailcraft/src",
        editableRoots: ["apps/mailcraft/src/", "crates/"],
        baseOnlyPaths: ["apps/mailcraft/Cargo.toml"],
      },
    },
  },
  {
    kind: "rust-trunk",
    id: "vectorcraft",
    name: "VectorCraft",
    source: "https://github.com/storytold/vectorcraft",
    version: "0.25.3",
    revision: "c390b247d77ec5ee50ac5e2bde6acb41c7fa8b9d",
    reviewedPatchSha256: sourcePackages["vectorcraft-compare-gaps"].patchId,
    additionalReviewedPatches: [
      {
        name: sourcePackages["vectorcraft-flag-fractional-edges"].manifest.title,
        description: sourcePackages["vectorcraft-flag-fractional-edges"].manifest.description,
        sha256: sourcePackages["vectorcraft-flag-fractional-edges"].patchId,
      },
    ],
    webDir: "apps/vectorcraft-web",
    cargoBin: "vectorcraft-web",
    cargoProfile: "debug",
    wasmBindgen: "0.2.129",
    minRustMinor: 95,
    needsAppleTools: true,
    fontsSource: "https://github.com/storytold/craft-fonts",
    fontsRevision: "16bbfc3d451fad51971ca3f2a28c1e69e279b67c",
    canvasId: "vectorcraft_canvas",
    editableRoots: ["apps/vectorcraft-web/", "crates/"],
  },
  {
    kind: "rust-trunk",
    id: "lightcraft",
    name: "LightCraft",
    source: "https://github.com/storytold/lightcraft",
    version: "0.23.0",
    revision: "4ddea79fae78d10b3d2b86ac108a26fa9ed01581",
    reviewedPatchSha256: sourcePackages["lightcraft-focus-peaking"].patchId,
    previousReviewedPatchSha256: sourcePackages["lightcraft-focus-peaking"].previousPatchIds,
    additionalReviewedPatches: [
      {
        name: sourcePackages["lightcraft-blink-compare"].manifest.title,
        description: sourcePackages["lightcraft-blink-compare"].manifest.description,
        sha256: sourcePackages["lightcraft-blink-compare"].patchId,
        previousPatchIds: sourcePackages["lightcraft-blink-compare"].previousPatchIds,
      },
      {
        name: sourcePackages["lightcraft-darkroom"].manifest.title,
        description: sourcePackages["lightcraft-darkroom"].manifest.description,
        sha256: sourcePackages["lightcraft-darkroom"].patchId,
        previousPatchIds: sourcePackages["lightcraft-darkroom"].previousPatchIds,
      },
    ],
    webDir: "apps/lightcraft-web",
    cargoBin: "lightcraft-web",
    cargoProfile: "debug",
    build: "xtask-web",
    wasmBindgen: "0.2.129",
    minRustMinor: 95,
    fontsSource: "https://github.com/storytold/craft-fonts",
    fontsRevision: "b076417b5880bd4154bd22f00695b1d28c6bea83",
    canvasId: "lightcraft_canvas",
    baseOnlyPaths: [
      "apps/lightcraft/src/session.rs",
      "crates/engine/tests/export_memory.rs",
      "crates/ui-egui/locales/cs.json",
      "crates/ui-egui/locales/de-formats.json",
      "crates/ui-egui/locales/de.json",
      "crates/ui-egui/locales/es.json",
      "crates/ui-egui/locales/fi.json",
      "crates/ui-egui/locales/fr.json",
      "crates/ui-egui/locales/id.json",
      "crates/ui-egui/locales/it.json",
      "crates/ui-egui/locales/ja.json",
      "crates/ui-egui/locales/ka.json",
      "crates/ui-egui/locales/pl.json",
      "crates/ui-egui/locales/pt-br.json",
      "crates/ui-egui/locales/ru.json",
      "crates/ui-egui/locales/sv.json",
      "crates/ui-egui/locales/uk.json",
      "crates/ui-egui/locales/vi.json",
      "crates/ui-egui/locales/zh-hans.json",
      "crates/ui-egui/locales/zh-hant.json",
    ],
    editableRoots: ["apps/lightcraft-web/", "crates/"],
  },
  {
    kind: "rust-trunk",
    id: "solidcraft",
    name: "SolidCraft",
    source: "https://github.com/tangency-labs/solidcraft",
    version: "0.62.0",
    revision: "dd93d97dabb9425838c3523bcd2a2a827ea37c09",
    reviewedPatchSha256: sourcePackages["solidcraft-check-bed-fit"].patchId,
    additionalReviewedPatches: [
      {
        name: sourcePackages["solidcraft-compare-blanks"].manifest.title,
        description: sourcePackages["solidcraft-compare-blanks"].manifest.description,
        sha256: sourcePackages["solidcraft-compare-blanks"].patchId,
      },
    ],
    webDir: "apps/solidcraft-web",
    cargoBin: "solidcraft-web",
    cargoProfile: "web-release",
    wasmBindgen: "0.2.129",
    minRustMinor: 95,
    needsAppleTools: true,
    fontsSource: "https://github.com/storytold/craft-fonts",
    fontsRevision: "b076417b5880bd4154bd22f00695b1d28c6bea83",
    canvasId: "solidcraft_canvas",
    editableRoots: ["apps/solidcraft-web/", "crates/"],
  },
  {
    kind: "rust-trunk",
    id: "texturecraft",
    name: "TextureCraft",
    source: "https://github.com/storytold/texturecraft",
    version: "0.7.3",
    revision: "ba453860ff28cca2a571b95cebbe19753a8713e5",
    reviewedPatchSha256: sourcePackages["texturecraft-check-seams"].patchId,
    additionalReviewedPatches: [
      {
        name: sourcePackages["texturecraft-budget-maps"].manifest.title,
        description: sourcePackages["texturecraft-budget-maps"].manifest.description,
        sha256: sourcePackages["texturecraft-budget-maps"].patchId,
      },
    ],
    webDir: "apps/texturecraft-web",
    cargoBin: "texturecraft-web",
    cargoProfile: "wasm-release",
    wasmBindgen: "0.2.129",
    minRustMinor: 95,
    needsAppleTools: true,
    fontsSource: "https://github.com/storytold/craft-fonts",
    fontsRevision: "aced4137c022f1f587624d48e81ec77e1914a9cc",
    canvasId: "texturecraft_canvas",
    baseOnlyPaths: [
      "crates/render/Cargo.toml",
      "crates/ui-egui/Cargo.toml",
      "crates/ui-egui/tests/it/settings_window.rs",
    ],
    editableRoots: ["apps/texturecraft-web/", "crates/"],
  },
  {
    kind: "node-vite",
    ...drawingCapabilities,
    baseOnlyPaths: ["packages/excalidraw/tests/__snapshots__/regressionTests.test.tsx.snap"],
    id: "excalidraw",
    name: "Excalidraw",
    source: "https://github.com/excalidraw/excalidraw",
    version: "0.18.1",
    revision: "a2ec2889babf7d2295469c6d90ebe77fae57df84",
    reviewedPatchSha256: sourcePackages["excalidraw-code"].patchId,
    previousReviewedPatchSha256: sourcePackages["excalidraw-code"].previousPatchIds,
    additionalReviewedPatches: [
      {
        name: sourcePackages["excalidraw-slides"].manifest.title,
        description: sourcePackages["excalidraw-slides"].manifest.description,
        sha256: sourcePackages["excalidraw-slides"].patchId,
        previousPatchIds: sourcePackages["excalidraw-slides"].previousPatchIds,
      },
      {
        name: sourcePackages["excalidraw-paste-table"].manifest.title,
        description: sourcePackages["excalidraw-paste-table"].manifest.description,
        sha256: sourcePackages["excalidraw-paste-table"].patchId,
      },
      {
        name: sourcePackages["excalidraw-insert-equation"].manifest.title,
        description: sourcePackages["excalidraw-insert-equation"].manifest.description,
        sha256: sourcePackages["excalidraw-insert-equation"].patchId,
        previousPatchIds: sourcePackages["excalidraw-insert-equation"].previousPatchIds,
      },
      {
        name: "Export grid",
        description: sourcePackages["excalidraw-export-grid"].manifest.description,
        sha256: sourcePackages["excalidraw-export-grid"].patchId,
        previousPatchIds: sourcePackages["excalidraw-export-grid"].previousPatchIds,
      },
      {
        name: "Highlight words",
        description: sourcePackages["excalidraw-highlight-words"].manifest.description,
        sha256: sourcePackages["excalidraw-highlight-words"].patchId,
        previousPatchIds: sourcePackages["excalidraw-highlight-words"].previousPatchIds,
      },
      {
        name: "Select branch",
        description: sourcePackages["excalidraw-select-branch"].manifest.description,
        sha256: sourcePackages["excalidraw-select-branch"].patchId,
      },
      {
        name: "Tidy diagram",
        description: sourcePackages["excalidraw-tidy-diagram"].manifest.description,
        sha256: sourcePackages["excalidraw-tidy-diagram"].patchId,
      },
      {
        name: sourcePackages["excalidraw-run-diagram"].manifest.title,
        description: sourcePackages["excalidraw-run-diagram"].manifest.description,
        sha256: sourcePackages["excalidraw-run-diagram"].patchId,
      },
      {
        name: "Agent mentions",
        description: sourcePackages["excalidraw-agent-mentions"].manifest.description,
        sha256: sourcePackages["excalidraw-agent-mentions"].patchId,
        previousPatchIds: sourcePackages["excalidraw-agent-mentions"].previousPatchIds,
      },
    ],
    retiredReviewedPatches: [
      {
        name: "Fixed Dark Mode",
        description: "No longer offered in the Store. You can keep using it or remove it.",
        sha256: "b41138a4398e7904fe046198081206ef8bf283778857c623873f660c69b6bc05",
        previousPatchIds: [
          "058e9c967da7bbe3bda63d1d7c4092aa98459475cee766233f1d86c5b187ab83",
          "cf3d62a9ebd63572aa89f46911ba4369303957108a446e9b73776e65179ecd86",
        ],
        supersededByBase: true,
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
    finalize: "offlineAssets",
    id: "squoosh",
    name: "Squoosh",
    source: "https://github.com/GoogleChromeLabs/squoosh",
    version: "2.0.0-e8d35e0",
    revision: "e8d35e0fb66eb16eff6fe8fc773eabcbb7128de3",
    reviewedPatchSha256: sourcePackages["squoosh-batch"].patchId,
    previousReviewedPatchSha256: sourcePackages["squoosh-batch"].previousPatchIds,
    additionalReviewedPatches: [
      {
        name: sourcePackages["squoosh-presets"].manifest.title,
        description: sourcePackages["squoosh-presets"].manifest.description,
        sha256: sourcePackages["squoosh-presets"].patchId,
        previousPatchIds: sourcePackages["squoosh-presets"].previousPatchIds,
      },
      {
        name: sourcePackages["squoosh-crop-freely"].manifest.title,
        description: sourcePackages["squoosh-crop-freely"].manifest.description,
        sha256: sourcePackages["squoosh-crop-freely"].patchId,
        previousPatchIds: sourcePackages["squoosh-crop-freely"].previousPatchIds,
      },
      {
        name: sourcePackages["squoosh-choose-background"].manifest.title,
        description: sourcePackages["squoosh-choose-background"].manifest.description,
        sha256: sourcePackages["squoosh-choose-background"].patchId,
      },
      {
        name: sourcePackages["squoosh-limit-size"].manifest.title,
        description: sourcePackages["squoosh-limit-size"].manifest.description,
        sha256: sourcePackages["squoosh-limit-size"].patchId,
      },
    ],
    webDir: ".",
    nodeMajor: 22,
    entryMarker: "squoosh",
    editableRoots: [
      "src/client/",
      "src/shared/prerendered-app/Intro/",
      "src/features/encoders/webP/client/index.tsx",
    ],
  },
  {
    kind: "node-angular",
    id: "super-productivity",
    name: "Super Productivity",
    source: "https://github.com/super-productivity/super-productivity",
    version: "20.3.2",
    revision: "6b023e11b87c2e5087950ac203eea941e4d79ade",
    stock: {
      url: "https://github.com/BuilderIO/agent-native-desktop/releases/download/stock-super-productivity-20.3.2-7719d27b2cad/super-productivity-20.3.2.zip",
      size: 9151996,
      sha256: "7719d27b2cad345fff4bd6e6b87dbc8c922a9ea2a30df7436ae85c89f47b5546",
    },
    reviewedPatchSha256: sourcePackages["super-productivity-focus3"].patchId,
    previousReviewedPatchSha256: sourcePackages["super-productivity-focus3"].previousPatchIds,
    additionalReviewedPatches: [
      {
        name: "Reschedule overdue tasks",
        description: "Move missed plans together without changing deadlines.",
        sha256: sourcePackages["super-productivity-freshstart"].patchId,
      },
      {
        name: sourcePackages["super-productivity-quick-capture"].manifest.title,
        description: sourcePackages["super-productivity-quick-capture"].manifest.description,
        sha256: sourcePackages["super-productivity-quick-capture"].patchId,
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
    reviewedPatchSha256: sourcePackages["hyperframes-narration"].patchId,
    previousReviewedPatchSha256: sourcePackages["hyperframes-narration"].previousPatchIds,
    additionalReviewedPatches: [
      {
        name: "Copy chapters",
        description:
          "Paste a finished list of chapter titles and timestamps straight into a video description.",
        sha256: sourcePackages["hyperframes-copy-chapters"].patchId,
      },
      {
        name: sourcePackages["hyperframes-zoom-clicks"].manifest.title,
        description: sourcePackages["hyperframes-zoom-clicks"].manifest.description,
        sha256: sourcePackages["hyperframes-zoom-clicks"].patchId,
      },
    ],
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
    reviewedPatchSha256: sourcePackages["posthog-pin-baseline"].patchId,
    additionalReviewedPatches: [
      {
        name: sourcePackages["posthog-rotate-dashboards"].manifest.title,
        description: sourcePackages["posthog-rotate-dashboards"].manifest.summary,
        sha256: sourcePackages["posthog-rotate-dashboards"].patchId,
      },
    ],
    webDir: "frontend",
    nodeMajor: 26,
    pnpmVersion: "11.28.5",
    entryMarker: "root",
    editableRoots: [
      "frontend/src/",
      "frontend/build.mjs",
      "products/dashboards/frontend/",
      "products/product_analytics/frontend/insights/shared/BoldNumber/BoldNumber.tsx",
    ],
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
    reviewedPatchSha256: sourcePackages["opencode-review"].patchId,
    previousReviewedPatchSha256: sourcePackages["opencode-review"].previousPatchIds,
    additionalReviewedPatches: [
      {
        name: "Diff bookmarks",
        description: sourcePackages["opencode-diff-bookmarks"].manifest.description,
        sha256: sourcePackages["opencode-diff-bookmarks"].patchId,
      },
    ],
    webDir: "packages/app",
    nodeMajor: 22,
    bunVersion: "1.4.5",
    entryMarker: "opencode",
    editableRoots: ["packages/app/src/", "packages/gui-plugins/src/review/"],
    workspacePrereqFilters: [],
  },
  {
    kind: "bun-vite",
    id: "openpencil",
    requiresLocalEdition: true,
    extraExtensions: [".vue"],
    name: "OpenPencil",
    source: "https://github.com/open-pencil/open-pencil",
    version: "0.19.0-beta.1",
    revision: "c67206c77864d0c4cf45d5852e217cc20943f676",
    reviewedPatchSha256: sourcePackages["openpencil-agent-mentions"].patchId,
    previousReviewedPatchSha256: sourcePackages["openpencil-agent-mentions"].previousPatchIds,
    additionalReviewedPatches: [
      {
        name: "Compare gaps",
        description: sourcePackages["openpencil-spacing-guides"].manifest.description,
        sha256: sourcePackages["openpencil-spacing-guides"].patchId,
        previousPatchIds: sourcePackages["openpencil-spacing-guides"].previousPatchIds,
      },
      {
        name: "Remap fonts",
        description: sourcePackages["openpencil-remap-fonts"].manifest.description,
        sha256: sourcePackages["openpencil-remap-fonts"].patchId,
      },
      {
        name: "Stress test text",
        description: sourcePackages["openpencil-stress-test-text"].manifest.description,
        sha256: sourcePackages["openpencil-stress-test-text"].patchId,
      },
      {
        name: "Preview breakpoints",
        description: sourcePackages["openpencil-preview-breakpoints"].manifest.description,
        sha256: sourcePackages["openpencil-preview-breakpoints"].patchId,
      },
      {
        name: "Simulate colorblindness",
        description: sourcePackages["openpencil-simulate-colorblindness"].manifest.description,
        sha256: sourcePackages["openpencil-simulate-colorblindness"].patchId,
      },
      {
        name: "Export sets",
        description: sourcePackages["openpencil-export-sets"].manifest.description,
        sha256: sourcePackages["openpencil-export-sets"].patchId,
      },
      {
        name: "Merge shades",
        description: sourcePackages["openpencil-merge-shades"].manifest.description,
        sha256: sourcePackages["openpencil-merge-shades"].patchId,
      },
      {
        name: "Copy all text",
        description: sourcePackages["openpencil-copy-all-text"].manifest.description,
        sha256: sourcePackages["openpencil-copy-all-text"].patchId,
      },
    ],
    webDir: ".",
    nodeMajor: 22,
    bunVersion: "1.4.5",
    entryMarker: "openpencil",
    editableRoots: ["src/", "packages/vue/src/", "packages/core/src/", "packages/scene-graph/src/"],
    baseOnlyPaths: ["vite/aliases.ts", "vite/automation.ts"],
    workspacePrereqFilters: ["@open-pencil/canvaskit", "@open-pencil/taffy"],
  },
  {
    kind: "pnpm-next",
    id: "opendesign",
    requiresLocalEdition: true,
    name: "OpenDesign",
    source: "https://github.com/nexu-io/open-design",
    version: "0.27.4",
    revision: "ed27ee546ea8a3a99e8842dbf118c4ecce8073e1",
    reviewedPatchSha256: sourcePackages["opendesign-comments"].patchId,
    additionalReviewedPatches: [
      {
        name: sourcePackages["opendesign-check-tap-targets"].manifest.title,
        description: sourcePackages["opendesign-check-tap-targets"].manifest.description,
        sha256: sourcePackages["opendesign-check-tap-targets"].patchId,
      },
    ],
    webDir: "apps/web",
    nodeMajor: 24,
    pnpmVersion: "10.33.2",
    entryMarker: "OpenDesign",
    baseOnlyPaths: ["apps/web/public/agent-native-bridge.js"],
    editableRoots: [
      "apps/web/src/",
      "apps/web/app/",
      "packages/components/src/",
      "apps/web/tests/",
    ],
    installFilters: ["@open-design/daemon...", "@open-design/web..."],
    workspacePrereqs: [{ dir: "", filters: ["@open-design/daemon...", "@open-design/web^..."] }],
    build: { program: "pnpm", args: ["exec", "next", "build"] },
    distDir: "out",
  },
  {
    kind: "pnpm-vite",
    id: "openslide",
    name: "Open Slide",
    source: "https://github.com/open-slide/open-slide",
    version: "2.6.0",
    revision: "94bd950352398dff9066ef6962dc7b26428fdf9b",
    reviewedPatchSha256: sourcePackages["openslide-agent-mentions"].patchId,
    previousReviewedPatchSha256: sourcePackages["openslide-agent-mentions"].previousPatchIds,
    additionalReviewedPatches: [
      {
        name: "Skip slides",
        description: sourcePackages["openslide-skip-slides"].manifest.description,
        sha256: sourcePackages["openslide-skip-slides"].patchId,
      },
      {
        name: "Rehearse slide timing",
        description: sourcePackages["openslide-speaker-notes"].manifest.description,
        sha256: sourcePackages["openslide-speaker-notes"].patchId,
      },
      {
        name: sourcePackages["openslide-print-handouts"].manifest.title,
        description: sourcePackages["openslide-print-handouts"].manifest.description,
        sha256: sourcePackages["openslide-print-handouts"].patchId,
      },
      {
        name: sourcePackages["openslide-loop-slides"].manifest.title,
        description: sourcePackages["openslide-loop-slides"].manifest.description,
        sha256: sourcePackages["openslide-loop-slides"].patchId,
      },
      {
        name: sourcePackages["openslide-speaker-teleprompter"].manifest.title,
        description: sourcePackages["openslide-speaker-teleprompter"].manifest.description,
        sha256: sourcePackages["openslide-speaker-teleprompter"].patchId,
        previousPatchIds: sourcePackages["openslide-speaker-teleprompter"].previousPatchIds,
      },
    ],
    webDir: "apps/demo",
    nodeMajor: 26,
    pnpmVersion: "10.17.0",
    baseOnlyPaths: ["packages/core/src/vite/loc-tags-plugin.ts", "apps/demo/open-slide.config.ts"],
    entryMarker: "open-slide",
    editableRoots: ["apps/demo/slides/", "apps/demo/themes/", "packages/core/src/app/"],
    installFilters: ["demo..."],
    workspacePrereqs: [{ dir: "", filters: ["@open-slide/core"] }],
    build: { program: "pnpm", args: ["run", "build"] },
    distDir: "dist",
  },
  {
    kind: "npm-next-standalone",
    id: "presenton",
    requiresLocalEdition: true,
    name: "Presenton",
    source: "https://github.com/presenton/presenton",
    version: "0.9.13-beta",
    revision: "604acf2e385e436367ee8179f1a7d47de44394ad",
    reviewedPatchSha256: sourcePackages["presenton-comments"].patchId,
    additionalReviewedPatches: [
      {
        name: sourcePackages["presenton-flag-overflow"].manifest.title,
        description: sourcePackages["presenton-flag-overflow"].manifest.description,
        sha256: sourcePackages["presenton-flag-overflow"].patchId,
      },
    ],
    webDir: "servers/nextjs",
    nodeMajor: 24,
    nodeMinMinor: 0,
    editableRoots: [
      "servers/nextjs/app/",
      "servers/nextjs/components/",
      "servers/nextjs/hooks/",
      "servers/nextjs/store/",
    ],
    baseOnlyPaths: [
      "servers/nextjs/next-env.d.ts",
      "servers/nextjs/next.config.mjs",
      "servers/nextjs/lib/agentNativeBridge.ts",
    ],
  },
  {
    ...localEdition,
    kind: "pnpm-vite",
    id: "pireel",
    name: "Pireel",
    source: "https://github.com/pireel/pireel",
    version: "0.1.0",
    revision: "f5a06e00da77573c52b324864a3742f5ca706aa5",
    reviewedPatchSha256: sourcePackages["pireel-import-captions"].patchId,
    additionalReviewedPatches: [
      {
        name: sourcePackages["pireel-correct-all"].manifest.title,
        description: sourcePackages["pireel-correct-all"].manifest.description,
        sha256: sourcePackages["pireel-correct-all"].patchId,
        previousPatchIds: sourcePackages["pireel-correct-all"].previousPatchIds,
      },
    ],
    webDir: "apps/studio-oss",
    nodeMajor: 26,
    pnpmVersion: "9.12.0",
    entryMarker: "Pireel Studio",
    editableRoots: ["packages/studio-ui/src/", "apps/studio-oss/src/"],
    baseOnlyPaths: ["packages/studio-engine/src/caption-word-edit.ts"],
    installFilters: [],
    workspacePrereqs: [],
    build: { program: "pnpm", args: ["exec", "vite", "build"] },
    distDir: "dist",
  },
  {
    ...localEdition,
    kind: "static",
    id: jspaintSource.id,
    name: "JS Paint",
    source: jspaintSource.upstream,
    version: jspaintSource.version,
    revision: jspaintSource.revision,
    reviewedPatchSha256: sourcePackages["jspaint-mirror-brush"].patchId,
    additionalReviewedPatches: [
      {
        name: sourcePackages["jspaint-tile-preview"].manifest.title,
        description: sourcePackages["jspaint-tile-preview"].manifest.description,
        sha256: sourcePackages["jspaint-tile-preview"].patchId,
      },
    ],
    webDir: ".",
    files: jspaintSource.files,
    entryMarker: "JS Paint",
    editableRoots: ["index.html", "src/", "styles/"],
  },
  {
    kind: "npm-electron",
    id: "genoffice",
    name: "GenOffice",
    source: "https://github.com/genspark-ai/genoffice",
    version: "0.15.893",
    revision: "2fe04a9e3ec7568f3bf1e4a31a35702b47e47e02",
    webDir: "apps/shell",
    nodeMajor: 22,
    minRustMinor: 95,
    needsAppleTools: true,
    editableRoots: ["apps/", "packages/"],
    isolate: true,
    allowDraft: true,
    requiresLocalEdition: true,
    macApp: {
      dataDir: "genoffice-mac",
      profileDir: "genoffice",
      name: "GenOffice",
      // A different name from the maker's app, so the two never share a bundle or data folder.
      executable: "GenOffice Mod",
      bundleId: "com.agentnative.genoffice-mod",
      hashKey: "genOfficeHash",
      identity: "Resources/agent-native-build",
      build: {
        tool: "electron",
        scripts: ["notices", "build:all"],
        app: "apps/shell",
        env: {},
        timeoutMs: 3_600_000,
      },
      entryFile: "src/main/index.ts",
      notice: { downloadGB: 1, freeGB: 9, minutes: 10 },
      guide: {
        editing: "You are editing upstream TypeScript for the GenOffice Mac app.",
        keep: "- Keep the app's updater and usage analytics off.",
      },
      overrides: {
        webDir: "apps/shell",
        editableRoots: ["apps/", "packages/"],
        baseOnlyPaths: [],
      },
    },
  },
  ...(skylineRelease ? [skylineEditorSpec] : []),
  univerEditorSpec,
];

export const editorSourceSpecs: readonly EditorSourceSpec[] =
  rawEditorSourceSpecs.map(withPackagedPreviousIds);

// These curated editors run in dedicated cross-origin-isolated WebContentsView tabs.
export const isolatedSourceTabs: ReadonlySet<string> = new Set([
  "actual-budget",
  "affine",
  "opendaw",
  "pireel",
]);

export function editorSourceById(id: string): EditorSourceSpec | undefined {
  return editorSourceSpecs.find((spec) => spec.id === id);
}

export function isSourceEditableEditor(id: string): id is EditorSourceSpec["id"] {
  return editorSourceSpecs.some((spec) => spec.id === id);
}

// Shared by the editable idea and the matching pinned patch when adapting it.
export const editorPatchIntents = {
  posthog: sourcePackages["posthog-pin-baseline"].manifest.metadata.intent,
  "actual-budget": sourcePackages["actual-budget-check-balances"].manifest.metadata.intent,
  affine: sourcePackages["affine-export-markdown"].manifest.metadata.intent,
  pireel: sourcePackages["pireel-import-captions"].manifest.metadata.intent,
  opendaw: sourcePackages["opendaw-strip-silence"].manifest.metadata.intent,
  figcraft: sourcePackages["figcraft-classic"].manifest.metadata.intent,
  photocraft: sourcePackages["photocraft-history"].manifest.metadata.intent,
  pdfcraft: sourcePackages["pdfcraft-ocr"].manifest.metadata.intent,
  deckcraft: sourcePackages["deckcraft-estimate-pacing"].manifest.metadata.intent,
  wordcraft: sourcePackages["wordcraft-find-repeats"].manifest.metadata.intent,
  designcraft: sourcePackages["designcraft-size-cover"].manifest.metadata.intent,
  cadcraft: sourcePackages["cadcraft-total-paths"].manifest.metadata.intent,
  filmcraft: sourcePackages["filmcraft-copy-chapters"].manifest.metadata.intent,
  soundcraft: sourcePackages["soundcraft-select-alternates"].manifest.metadata.intent,
  materialcraft: sourcePackages["materialcraft-find-dead-ends"].manifest.metadata.intent,
  effectcraft: sourcePackages["effectcraft-find-gaps"].manifest.metadata.intent,
  gridcraft: sourcePackages["gridcraft-unpivot-columns"].manifest.metadata.intent,
  notecraft: sourcePackages["notecraft-show-backlinks"].manifest.metadata.intent,
  mailcraft: sourcePackages["mailcraft-split-inbox"].manifest.metadata.intent,
  vectorcraft: sourcePackages["vectorcraft-compare-gaps"].manifest.metadata.intent,
  lightcraft: sourcePackages["lightcraft-focus-peaking"].manifest.metadata.intent,
  solidcraft: sourcePackages["solidcraft-check-bed-fit"].manifest.metadata.intent,
  texturecraft: sourcePackages["texturecraft-check-seams"].manifest.metadata.intent,
  hyperframes: sourcePackages["hyperframes-narration"].manifest.metadata.intent,
  opencode: sourcePackages["opencode-review"].manifest.metadata.intent,
  squoosh: sourcePackages["squoosh-batch"].manifest.metadata.intent,
  excalidraw: sourcePackages["excalidraw-code"].manifest.metadata.intent,
  "super-productivity": sourcePackages["super-productivity-focus3"].manifest.metadata.intent,
  openslide: sourcePackages["openslide-agent-mentions"].manifest.metadata.intent,
  openpencil: sourcePackages["openpencil-agent-mentions"].manifest.metadata.intent,
  jspaint: sourcePackages["jspaint-mirror-brush"].manifest.metadata.intent,
  presenton: sourcePackages["presenton-comments"].manifest.metadata.intent,
  opendesign: sourcePackages["opendesign-comments"].manifest.metadata.intent,
  genoffice:
    "When I undo a sort or delete on a large sheet, bring back every row, including the ones below the visible area.",
  univer:
    "Add an Ask button that shows the exact cells I selected, then asks one of my local agents about only those cells. Show what will be sent before I press Ask, send nothing until I do, and show the answer in the same window. Verify that closing the window shares nothing and that my sheet is unchanged.",
} as const;
