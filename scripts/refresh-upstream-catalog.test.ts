// oxlint-disable effecttsgo/node-builtin-import -- Exercises catalog parsing, rewriting and consistency checks against temp directories.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import {
  checkPinConsistency,
  parseArtcraftCatalog,
  parseSha256Sums,
  parseT3Guest,
  selectLatestStableRelease,
  updateArtcraftEntry,
  updateT3GuestSource,
  verifyLicenseSpdx,
} from "./refresh-upstream-catalog.ts";

const repoRoot = NodePath.resolve(import.meta.dirname, "..");

it("parses real artcraftCatalog.ts and t3Guest.ts and validates cross-file consistency", async () => {
  const catalogSrc = await NodeFSP.readFile(
    NodePath.join(repoRoot, "agent-native/shell/artcraftCatalog.ts"),
    "utf8",
  );
  const t3Src = await NodeFSP.readFile(
    NodePath.join(repoRoot, "agent-native/shell/t3Guest.ts"),
    "utf8",
  );
  const catalog = parseArtcraftCatalog(catalogSrc);
  const t3 = parseT3Guest(t3Src);

  expect(catalog.find((app) => app.id === "figcraft")?.version).toBe("0.20.0");
  expect(catalog.find((app) => app.id === "photocraft")?.version).toBe("0.24.6");
  expect(t3.version).toMatch(/^\d+\.\d+\.\d+$/);
  expect(t3.revision).toMatch(/^[a-f0-9]{40}$/);

  const consistency = checkPinConsistency(repoRoot, catalog, t3);
  expect([...consistency.entries()]).toEqual([]);
});

it.each([
  "figcraft",
  "photocraft",
  "filmcraft",
  "effectcraft",
  "gridcraft",
  "deckcraft",
  "wordcraft",
  "notecraft",
  "mailcraft",
  "lightcraft",
  "pdfcraft",
])("keeps %s refreshable before release overrides", async (id) => {
  const source = await NodeFSP.readFile(
    NodePath.join(repoRoot, "agent-native/shell/artcraftCatalog.ts"),
    "utf8",
  );
  const pin = parseArtcraftCatalog(source).find((app) => app.id === id)!;
  expect(pin.url).toContain(`/${pin.repo}/releases/download/v${pin.version}/`);
  expect(pin.sha256).toMatch(/^[a-f0-9]{64}$/);
  const next = {
    version: "9.9.9",
    url: pin.url.replaceAll(pin.version, "9.9.9"),
    sha256: "a".repeat(64),
  };
  const updated = updateArtcraftEntry(source, id, next);
  expect(parseArtcraftCatalog(updated).find((app) => app.id === id)).toMatchObject(next);
  expect(updated).toContain(`...editorDownloads.${id}`);
});

it("selects only non-draft non-prerelease stable releases with matching assets", () => {
  const selected = selectLatestStableRelease(
    [
      {
        tag_name: "v0.1.17-nightly.20261213.6171",
        draft: false,
        prerelease: true,
        assets: [
          {
            name: "t3-0.1.17-nightly.20261213.6171-darwin-arm64.tar.gz",
            size: 100,
            browser_download_url: "https://example.org/nightly.tar.gz",
          },
        ],
      },
      {
        tag_name: "v0.2.0",
        draft: true,
        prerelease: false,
        assets: [
          {
            name: "t3-0.2.0-darwin-arm64.tar.gz",
            size: 100,
            browser_download_url: "https://example.org/draft.tar.gz",
          },
        ],
      },
      {
        tag_name: "v0.1.16",
        draft: false,
        prerelease: false,
        assets: [
          {
            name: "t3-0.1.16-darwin-arm64.tar.gz",
            size: 100,
            browser_download_url: "https://example.org/stable.tar.gz",
          },
        ],
      },
    ],
    /^t3-.*-darwin-arm64\.tar\.gz$/,
  );
  expect(selected?.version).toBe("0.1.16");
  expect(selected?.asset.name).toBe("t3-0.1.16-darwin-arm64.tar.gz");
});

it("parses SHA256SUMS, checks licenses and rewrites catalog and t3Guest pins cleanly", () => {
  const hashA = "a".repeat(64);
  const hashB = "b".repeat(64);
  const hashC = "c".repeat(64);
  const sums = parseSha256Sums(`${hashA}  t3-0.1.16-darwin-arm64.tar.gz\n${hashB} *other.zip\n`);
  expect(sums.get("t3-0.1.16-darwin-arm64.tar.gz")).toBe(hashA);
  expect(sums.get("other.zip")).toBe(hashB);

  expect(verifyLicenseSpdx("MIT")).toBe(true);
  expect(verifyLicenseSpdx("Apache-2.0")).toBe(true);
  expect(verifyLicenseSpdx("NOASSERTION")).toBe(false);
  expect(verifyLicenseSpdx(null)).toBe(false);

  const catalogSample = `export const artcraftCatalog = [\n  {\n    id: "figcraft",\n    name: "FigCraft",\n    source: "https://github.com/storytold/figcraft",\n    web: {\n      version: "0.20.0",\n      url: "https://github.com/storytold/figcraft/releases/download/v0.20.0/figcraft-web-0.20.0.zip",\n      sha256: "${hashA}",\n    },\n  },\n];\n`;
  const updatedCatalog = updateArtcraftEntry(catalogSample, "figcraft", {
    version: "0.21.0",
    url: "https://github.com/storytold/figcraft/releases/download/v0.21.0/figcraft-web-0.21.0.zip",
    sha256: hashB,
  });
  expect(parseArtcraftCatalog(updatedCatalog)[0]).toMatchObject({
    id: "figcraft",
    version: "0.21.0",
    sha256: hashB,
  });

  const t3Sample = `const packageUrl = "pkg:github/pingdotgg/t3code@${"1".repeat(40)}";\nconst version = "0.1.16";\nexport const t3Guest = {\n  archiveHash: "${hashA}",\n  executableHash: "${hashA}",\n  clientHash: "${hashA}",\n} as const;\n`;
  const updatedT3 = updateT3GuestSource(t3Sample, {
    version: "0.1.17",
    archiveHash: hashB,
    executableHash: hashC,
    clientHash: hashB,
  });
  expect(parseT3Guest(updatedT3)).toMatchObject({
    version: "0.1.17",
    archiveHash: hashB,
    executableHash: hashC,
    clientHash: hashB,
  });
});

it("detects cross-file drift when editorSources.ts or FigcraftTabs.ts lag behind artcraftCatalog", async () => {
  await using dir = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "pin-check-"));
  await NodeFSP.mkdir(NodePath.join(dir.path, "apps/desktop/src/electron"), { recursive: true });
  await NodeFSP.mkdir(NodePath.join(dir.path, "agent-native/shell"), { recursive: true });
  await NodeFSP.mkdir(NodePath.join(dir.path, "scripts"), { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(dir.path, "apps/desktop/src/electron/FigcraftTabs.ts"),
    'app.version !== "0.19.0"',
  );
  await NodeFSP.writeFile(
    NodePath.join(dir.path, "agent-native/shell/editorSources.ts"),
    'id: "figcraft",\nversion: "0.19.0",\n},',
  );
  await NodeFSP.writeFile(
    NodePath.join(dir.path, "scripts/brand-url-guard.mjs"),
    `pkg:github/pingdotgg/t3code@${"0".repeat(40)}`,
  );

  const issues = checkPinConsistency(
    dir.path,
    [
      {
        id: "figcraft",
        name: "FigCraft",
        repo: "storytold/figcraft",
        version: "0.20.0",
        url: "https://github.com/storytold/figcraft/releases/download/v0.20.0/figcraft-web-0.20.0.zip",
        sha256: "a".repeat(64),
      },
    ],
    {
      id: "t3",
      repo: "pingdotgg/t3code",
      revision: "1".repeat(40),
      version: "0.1.16",
      archive:
        "https://github.com/pingdotgg/t3code/releases/download/v0.1.16/t3-0.1.16-darwin-arm64.tar.gz",
      archiveHash: "a".repeat(64),
      executableHash: "b".repeat(64),
      clientHash: "c".repeat(64),
    },
  );
  expect(issues.get("figcraft")?.length).toBe(2);
  expect(issues.get("t3")?.length).toBe(1);
});

const editorSourcesFixture = (figcraftVersion: string) =>
  [
    "export interface RustTrunkEditorSourceSpec {",
    '  readonly id: "figcraft" | "photocraft";',
    "}",
    "export const univerEditorSpec = {",
    '  id: "univer",',
    '  version: "1.6.3",',
    "};",
    "export const editorSourceSpecs = [",
    "  {",
    '    id: "figcraft",',
    '    name: "FigCraft",',
    `    version: "${figcraftVersion}",`,
    "  },",
    "];",
    "",
  ].join("\n");

async function editorSourcesIssues(figcraftVersion: string) {
  await using dir = await NodeFSP.mkdtempDisposable(NodePath.join(NodeOS.tmpdir(), "pin-check-"));
  await NodeFSP.mkdir(NodePath.join(dir.path, "agent-native/shell"), { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(dir.path, "agent-native/shell/editorSources.ts"),
    editorSourcesFixture(figcraftVersion),
  );
  const issues = checkPinConsistency(
    dir.path,
    [
      {
        id: "figcraft",
        name: "FigCraft",
        repo: "storytold/figcraft",
        version: "0.20.0",
        url: "https://github.com/storytold/figcraft/releases/download/v0.20.0/figcraft-web-0.20.0.zip",
        sha256: "a".repeat(64),
      },
    ],
    {
      id: "t3",
      repo: "pingdotgg/t3code",
      revision: "1".repeat(40),
      version: "0.1.16",
      archive:
        "https://github.com/pingdotgg/t3code/releases/download/v0.1.16/t3-0.1.16-darwin-arm64.tar.gz",
      archiveHash: "a".repeat(64),
      executableHash: "b".repeat(64),
      clientHash: "c".repeat(64),
    },
  );
  return issues.get("figcraft") ?? [];
}

it("reads the FigCraft source pin from its own spec, not a type union or another app's version", async () => {
  expect(await editorSourcesIssues("0.20.0")).toEqual([]);
});

it("still reports a real FigCraft source mismatch when another app's version sits between", async () => {
  const issues = await editorSourcesIssues("0.19.0");
  expect(issues).toEqual(["editorSources.ts pins 0.19.0 while artcraftCatalog pins 0.20.0."]);
  expect(issues.join(" ")).not.toContain("1.6.3");
});
