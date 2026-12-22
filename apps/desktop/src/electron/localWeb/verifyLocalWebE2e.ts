// oxlint-disable effecttsgo/node-builtin-import -- Reusable synthetic E2E verifier for LocalWeb apps in an isolated temp profile.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  createLocalWebApp,
  installLocalWebRuntime,
  type LocalWebAppOptions,
} from "../LocalWebApp.ts";
import { LOCAL_WEB_TOKEN_HEADER } from "../LocalWebGateway.ts";
import type { LocalWebManifest } from "../LocalWebManifest.ts";

export interface LocalWebStartedServer {
  readonly origin: string;
  readonly url: string;
  readonly version: string;
  readonly guest: {
    readonly storage: string;
    readonly headers: Readonly<Record<string, string>>;
  };
  readonly stop: () => Promise<void>;
}

export interface LocalWebE2eEvidence {
  readonly appId: string;
  readonly name: string;
  readonly version: string;
  readonly transport: "socket" | "loopback";
  readonly startedAt: string;
  readonly completedAt: string;
  readonly starterModIds: readonly string[];
  readonly steps: {
    readonly install: { readonly version: string };
    readonly stock: {
      readonly status: number;
      readonly unauthedStatus: number;
      readonly sha256: string;
      readonly snapshot: string;
    };
    readonly edited: {
      readonly status: number;
      readonly cssServed: boolean;
      readonly jsServed: boolean;
      readonly sha256: string;
      readonly snapshot: string;
    };
    readonly starterMods: {
      readonly status: number;
      readonly verifiedMods: readonly string[];
      readonly sha256: string;
      readonly snapshot: string;
    };
    readonly reverted: {
      readonly status: number;
      readonly mod404: boolean;
      readonly sha256: string;
      readonly snapshot: string;
    };
  };
}

export interface VerifyLocalWebE2eOptions {
  readonly manifest: LocalWebManifest;
  readonly evidenceDir: string;
  readonly signal?: AbortSignal;
  readonly appOptions?: LocalWebAppOptions;
  readonly customCss?: string;
  readonly customJs?: string;
}

const DEFAULT_CUSTOM_CSS = "html[data-an-e2e-edit] { outline: 2px solid #0ea5e9; }\n";
const DEFAULT_CUSTOM_JS =
  '(() => { document.documentElement.setAttribute("data-an-e2e-edit", "on"); })();\n';

const sha256 = (value: string) =>
  NodeCrypto.createHash("sha256").update(value, "utf8").digest("hex");

async function fetchText(url: string, headers: Readonly<Record<string, string>> = {}) {
  // oxlint-disable-next-line effecttsgo/global-fetch -- Talks only to our own 127.0.0.1 LocalWebGateway instance.
  const response = await fetch(url, { headers, redirect: "manual", credentials: "omit" });
  return { status: response.status, body: await response.text() };
}

async function openServer(
  app: ReturnType<typeof createLocalWebApp>,
  signal: AbortSignal,
): Promise<LocalWebStartedServer> {
  const tab = app.tab as unknown as {
    start(launchSignal: AbortSignal): Promise<LocalWebStartedServer>;
  };
  return tab.start(signal);
}

// Verifies the real LocalWeb lifecycle in a throwaway profile: pinned install, gated stock open,
// synthetic prompt edit via custom/mod.{css,js}, both starter mods on, full undo/revert, and
// preserved evidence artifacts. Never reads or writes personal profiles or external accounts.
export async function verifyLocalWebE2e(
  options: VerifyLocalWebE2eOptions,
): Promise<LocalWebE2eEvidence> {
  const { manifest, evidenceDir } = options;
  const signal = options.signal ?? new AbortController().signal;
  // oxlint-disable-next-line effecttsgo/global-date -- Records real E2E receipt timestamp outside an Effect runtime.
  const startedAt = new Date().toISOString();
  const customCss = options.customCss ?? DEFAULT_CUSTOM_CSS;
  const customJs = options.customJs ?? DEFAULT_CUSTOM_JS;
  const starterMods = manifest.mods ?? [];
  if (starterMods.length < 2) {
    throw new Error(`${manifest.id} must define at least 2 starter mods before E2E verification.`);
  }

  await NodeFSP.mkdir(evidenceDir, { recursive: true, mode: 0o700 });
  const tempParent = await NodeFSP.mkdtemp(
    NodePath.join(NodeOS.tmpdir(), `an-e2e-${manifest.id}-`),
  );
  const base = NodePath.join(tempParent, manifest.id);
  let active: LocalWebStartedServer | undefined;

  const closeActive = async () => {
    const current = active;
    active = undefined;
    if (current) await current.stop();
  };

  try {
    const installedVersion = await installLocalWebRuntime(manifest, base, signal);
    const app = createLocalWebApp(base, manifest, options.appOptions);

    // 1. Open stock app and confirm strict gateway token enforcement.
    active = await openServer(app, signal);
    const pageUrl = new URL(active.url);
    pageUrl.hash = "";
    const authedHeaders = { ...active.guest.headers, accept: "text/html" };
    const unauthed = await fetchText(pageUrl.toString(), { accept: "text/html" });
    if (unauthed.status !== 403) {
      throw new Error(`Expected 403 without ${LOCAL_WEB_TOKEN_HEADER}, got ${unauthed.status}.`);
    }
    const stock = await fetchText(pageUrl.toString(), authedHeaders);
    if (stock.status !== 200 || stock.body.includes("/__local-web/")) {
      throw new Error(`Stock open failed (status ${stock.status}) or leaked mod tags.`);
    }
    const stockSnapshot = NodePath.join(evidenceDir, "01-stock.html");
    await NodeFSP.writeFile(stockSnapshot, stock.body, { mode: 0o600 });
    await closeActive();

    // 2. Apply synthetic prompt edit in custom/mod.{css,js} and observe live injection.
    const customDir = NodePath.join(base, "custom");
    await NodeFSP.mkdir(customDir, { recursive: true, mode: 0o700 });
    await NodeFSP.writeFile(NodePath.join(customDir, "mod.css"), customCss, { mode: 0o600 });
    await NodeFSP.writeFile(NodePath.join(customDir, "mod.js"), customJs, { mode: 0o600 });
    await app.setMod("custom", true);

    active = await openServer(app, signal);
    const editHeaders = { ...active.guest.headers, accept: "text/html" };
    const edited = await fetchText(active.origin + "/", editHeaders);
    const cssAsset = await fetchText(
      active.origin + "/__local-web/custom.css",
      active.guest.headers,
    );
    const jsAsset = await fetchText(active.origin + "/__local-web/custom.js", active.guest.headers);
    const cssServed = cssAsset.status === 200 && cssAsset.body === customCss;
    const jsServed = jsAsset.status === 200 && jsAsset.body === customJs;
    if (
      edited.status !== 200 ||
      !edited.body.includes("/__local-web/custom.css") ||
      !edited.body.includes("/__local-web/custom.js") ||
      !cssServed ||
      !jsServed
    ) {
      throw new Error("Synthetic prompt edit was not served cleanly through LocalWebGateway.");
    }
    const editedSnapshot = NodePath.join(evidenceDir, "02-edited.html");
    await NodeFSP.writeFile(editedSnapshot, edited.body, { mode: 0o600 });
    await closeActive();

    // 3. Apply both starter mods and observe both live in HTML and mod endpoints.
    for (const mod of starterMods) await app.setMod(mod.id, true);
    active = await openServer(app, signal);
    const modsPage = await fetchText(active.origin + "/", {
      ...active.guest.headers,
      accept: "text/html",
    });
    const verifiedMods: string[] = [];
    for (const mod of starterMods) {
      if (mod.style) {
        const res = await fetchText(
          `${active.origin}/__local-web/${mod.id}.css`,
          active.guest.headers,
        );
        if (!modsPage.body.includes(`/__local-web/${mod.id}.css`) || res.status !== 200) {
          throw new Error(`Starter mod ${mod.id} CSS did not load.`);
        }
      }
      if (mod.script) {
        const res = await fetchText(
          `${active.origin}/__local-web/${mod.id}.js`,
          active.guest.headers,
        );
        if (!modsPage.body.includes(`/__local-web/${mod.id}.js`) || res.status !== 200) {
          throw new Error(`Starter mod ${mod.id} script did not load.`);
        }
      }
      verifiedMods.push(mod.id);
    }
    const modsSnapshot = NodePath.join(evidenceDir, "03-starter-mods.html");
    await NodeFSP.writeFile(modsSnapshot, modsPage.body, { mode: 0o600 });
    await closeActive();

    // 4. Undo all starter mods and custom edit, then verify stock output returns.
    for (const mod of starterMods) await app.setMod(mod.id, false);
    await app.setMod("custom", false);
    await NodeFSP.rm(customDir, { recursive: true, force: true });

    active = await openServer(app, signal);
    const reverted = await fetchText(active.origin + "/", {
      ...active.guest.headers,
      accept: "text/html",
    });
    const firstMod = starterMods[0]!;
    const modCheck = await fetchText(
      `${active.origin}/__local-web/${firstMod.id}.${firstMod.script ? "js" : "css"}`,
      active.guest.headers,
    );
    if (
      reverted.status !== 200 ||
      reverted.body.includes("/__local-web/") ||
      modCheck.status !== 404
    ) {
      throw new Error("Undo did not restore stock HTML and remove mod endpoints.");
    }
    const revertedSnapshot = NodePath.join(evidenceDir, "04-reverted.html");
    await NodeFSP.writeFile(revertedSnapshot, reverted.body, { mode: 0o600 });
    await closeActive();

    const evidence: LocalWebE2eEvidence = {
      appId: manifest.id,
      name: manifest.name,
      version: manifest.version,
      transport: manifest.run.transport ?? "socket",
      startedAt,
      // oxlint-disable-next-line effecttsgo/global-date -- Records real E2E receipt timestamp outside an Effect runtime.
      completedAt: new Date().toISOString(),
      starterModIds: starterMods.map((mod) => mod.id),
      steps: {
        install: { version: installedVersion },
        stock: {
          status: stock.status,
          unauthedStatus: unauthed.status,
          sha256: sha256(stock.body),
          snapshot: stockSnapshot,
        },
        edited: {
          status: edited.status,
          cssServed,
          jsServed,
          sha256: sha256(edited.body),
          snapshot: editedSnapshot,
        },
        starterMods: {
          status: modsPage.status,
          verifiedMods,
          sha256: sha256(modsPage.body),
          snapshot: modsSnapshot,
        },
        reverted: {
          status: reverted.status,
          mod404: modCheck.status === 404,
          sha256: sha256(reverted.body),
          snapshot: revertedSnapshot,
        },
      },
    };
    await NodeFSP.writeFile(
      NodePath.join(evidenceDir, "receipt.json"),
      JSON.stringify(evidence, null, 2) + "\n",
      { mode: 0o600 },
    );
    return evidence;
  } finally {
    await closeActive();
    await NodeFSP.rm(tempParent, { recursive: true, force: true });
  }
}
