// @effect-diagnostics nodeBuiltinImport:off -- Reads the committed patches and hashes them.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { editorSourceById } from "@agent-native/shell/editorSources";
import { describe, expect, it } from "vite-plus/test";
import { validEditorPatch } from "./EditorSourceEditions.ts";
import {
  posthogCloudHosts,
  posthogConfigScript,
  posthogContentSecurityPolicy,
  posthogPreflight,
  renderPosthogShell,
  posthogTarget,
  readPosthogClientIds,
} from "./PosthogShell.ts";

const mods = NodePath.resolve(import.meta.dirname, "../../../../agent-native/mods/posthog");
const spec = editorSourceById("posthog")!;
const read = (...parts: string[]) => NodeFS.readFileSync(NodePath.join(mods, ...parts), "utf8");

describe("PostHog standalone shell", () => {
  it("answers only the requests the Django backend used to answer", () => {
    expect(posthogTarget("/agent-native-config.js")).toEqual({ kind: "config" });
    expect(posthogTarget("/_preflight/")).toEqual({ kind: "preflight" });
    expect(posthogTarget("/static/index.js")).toEqual({ kind: "file", name: "index.js" });
    expect(posthogTarget("/static/")).toEqual({ kind: "missing" });
    expect(posthogTarget("/api/users/@me/")).toEqual({ kind: "missing" });
    for (const route of ["/", "/login", "/oauth/callback", "/dashboard/1"]) {
      expect(posthogTarget(route)).toEqual({ kind: "shell" });
    }
  });

  it("injects only client ids the organization supplied, never a first-party id", () => {
    expect(readPosthogClientIds({})).toEqual({});
    expect(readPosthogClientIds({ AGENT_NATIVE_POSTHOG_CLIENT_ID_US: "short" })).toEqual({});
    const id = "a".repeat(40);
    expect(readPosthogClientIds({ AGENT_NATIVE_POSTHOG_CLIENT_ID_EU: id })).toEqual({ eu: id });
    expect(posthogConfigScript({})).toContain('"clientIds":{}');
    expect(posthogConfigScript({ us: id })).toContain(`"us":"${id}"`);
  });

  it("opens the network to the two cloud regions and nothing else", () => {
    const policy = posthogContentSecurityPolicy(
      "default-src 'self'; connect-src 'self' blob:; img-src 'self' blob: data:",
    );
    for (const host of posthogCloudHosts) expect(policy).toContain(host);
    expect(policy).not.toMatch(/connect-src[^;]*(\*|http:|https: )/);
  });

  it("looks like a ready self-hosted instance so the sign-in screen shows", () => {
    expect(posthogPreflight).toMatchObject({ initiated: true, cloud: false, is_debug: false });
  });
});

describe("PostHog pinned source and patches", () => {
  it("pins one upstream commit and never checks out the enterprise directory", () => {
    expect(spec.kind).toBe("pnpm-esbuild");
    expect(spec.revision).toMatch(/^[0-9a-f]{40}$/);
    if (spec.kind !== "pnpm-esbuild") return;
    expect(spec.sparseRules).toContain("!/ee/");
    expect(spec.editableRoots.some((root) => root.startsWith("ee/"))).toBe(false);
  });

  it("accepts every base patch and the reviewed density patch", () => {
    for (const name of NodeFS.readdirSync(mods).filter((file) => file.endsWith(".patch"))) {
      expect(validEditorPatch(spec, read(name), "base"), name).toBe(true);
    }
    const reviewed = read("reviewed", `${spec.revision}.patch`);
    expect(NodeCrypto.hash("sha256", reviewed)).toBe(spec.reviewedPatchSha256);
    expect(validEditorPatch(spec, reviewed)).toBe(true);
  });

  it("does not add a PostHog first-party OAuth client id", () => {
    const firstParty = [
      "47rGkjTTMRvkbfU1sdSXsqOGLyJBlbMneRkFKhmO",
      "VCRpJggenuNKqALWy2Um35S4mHbUcIPPg5hiA03K",
    ];
    const added = read("001-standalone.patch")
      .split("\n")
      .filter((line) => line.startsWith("+"))
      .join("\n");
    for (const id of firstParty) expect(added).not.toContain(id);
    expect(read("001-standalone.patch")).toContain("-        clientId: '47rGkjTT");
  });
});

describe("PostHog standalone shell", () => {
  const template = [
    '<head><script src="/agent-native-config.js"></script>',
    '{% if stable_chunks %}<script nonce="{{ request.csp_nonce }}">stable()</script>',
    '{% else %}<script nonce="{{ request.csp_nonce }}">default()</script>{% endif %}',
    "</head>",
  ].join("\n");

  it("keeps the default boot script and drops the nonce", () => {
    const html = renderPosthogShell(template);
    expect(html).toContain("<script>default()</script>");
    expect(html).not.toContain("stable()");
    expect(html).not.toMatch(/\{[{%]/);
  });

  it("refuses a template it cannot fully resolve", () => {
    expect(() => renderPosthogShell('<body>{% include "head.html" %}</body>')).toThrow(
      "standalone shell",
    );
  });
});
