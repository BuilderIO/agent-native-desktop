// oxlint-disable effecttsgo/node-builtin-import -- Reads the pinned patches and build recipe from the repository.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import { skylineProtectedPaths, skylineSource } from "@agent-native/shell/skylineSource";

const mods = NodePath.join(import.meta.dirname, "../../../../agent-native/upstream/mods/telegram");
const read = (name: string) => NodeFS.readFileSync(NodePath.join(mods, name), "utf8");
const patches = skylineSource.patches.map((patch) => ({ ...patch, text: read(patch.name) }));
const touched = patches.flatMap(({ text }) =>
  [...text.matchAll(/^diff --git a\/(\S+) b\/(\S+)$/gm)].map((match) => match[2]!),
);
const added = (text: string, file: string) => {
  const start = text.indexOf(`diff --git a/${file} b/${file}`);
  const end = text.indexOf("\ndiff --git ", start + 1);
  return text
    .slice(start, end === -1 ? undefined : end)
    .split("\n")
    .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
    .join("\n");
};

describe("Skyline source", () => {
  it("pins the upstream revision and every patch by digest", () => {
    expect(skylineSource.revision).toMatch(/^[0-9a-f]{40}$/);
    expect(
      NodeFS.readdirSync(mods)
        .filter((name) => name.endsWith(".patch"))
        .sort(),
    ).toEqual(skylineSource.patches.map((patch) => patch.name));
    for (const patch of patches)
      expect(NodeCrypto.createHash("sha256").update(patch.text).digest("hex")).toBe(patch.sha256);
    expect(read("build.sh")).toContain(`rev=${skylineSource.revision}`);
    expect(read("SOURCE.md")).toContain(skylineSource.revision);
    expect(read("SOURCE.md")).toContain(skylineSource.upstream);
  });

  it("ships the GPL text with the source and keeps it out of the MIT shell", () => {
    expect(read("LICENSE")).toContain("GNU GENERAL PUBLIC LICENSE");
    expect(read("LICENSE")).toContain("Version 3, 29 June 2007");
    expect(read("build.sh")).toContain('cp LICENSE "$out/LICENSE"');
    expect(read("build.sh")).toContain('cp "$here/"*.patch "$out/source-patches/"');
  });

  it("leaves Telegram's sponsored message surfaces untouched", () => {
    expect(touched.length).toBeGreaterThan(0);
    expect(touched.filter((file) => skylineProtectedPaths.test(file))).toEqual([]);
    for (const patch of patches) expect(patch.text).not.toMatch(/sponsored|BotAdPane|ReportAd/i);
    expect(read("SOURCE.md")).toContain("https://core.telegram.org/api/terms");
  });

  it("limits the private panel to a typed request and never touches Telegram data", () => {
    const own = touched.filter((file) => file.includes("agents/") || file.includes("Agents"));
    expect(own.sort()).toEqual([
      "src/components/common/agents/AgentsComposer.module.scss",
      "src/components/common/agents/AgentsComposer.tsx",
      "src/hooks/useAgentsAvailability.ts",
      "src/util/agents/agentsBridge.test.ts",
      "src/util/agents/agentsBridge.ts",
    ]);
    const code = patches.flatMap(({ text }) =>
      own.filter((file) => text.includes(`b/${file}`)).map((file) => added(text, file)),
    );
    const forbidden =
      /getGlobal|setGlobal|getActions|withGlobal|callApi|sendMessage|saveDraft|setTyping|selectChat|selectCurrentMessageList|selectChatMessage|localStorage|indexedDB|fetch\(|XMLHttpRequest|WebSocket|document\.|navigator\.clipboard/;
    expect(code).toHaveLength(own.length);
    for (const text of code) {
      expect(text.length).toBeGreaterThan(300);
      expect(text).not.toMatch(forbidden);
    }
    const composer = patches[0]!.text;
    expect(added(composer, "src/components/common/Composer.tsx")).not.toMatch(
      /openAgents\([^)]|requestAgentsReply|handleSend|inputRef/,
    );
    const composerAdded = added(composer, "src/components/common/Composer.tsx");
    expect(composerAdded).toContain("noFocusInterception={hasAttachments || isAgentsMode}");
    expect(composerAdded).toContain("isInMessageList && !hasAttachments");
    expect(composerAdded).toContain("isAgentsMode && 'agents-mode'");
    expect(composerAdded).toContain("closeAgents();");
  });

  it("adds the private @ entry as a sentinel that only opens the panel", () => {
    const text = patches[0]!.text;
    const forbidden =
      /getGlobal|setGlobal|getActions|withGlobal|callApi|sendMessage|saveDraft|selectChat|localStorage|indexedDB|fetch\(|WebSocket|navigator\.clipboard|requestAgentsReply/;
    for (const file of [
      "src/components/common/tooltips/extensions/richEditorTooltips/mention.ts",
      "src/components/common/tooltips/extensions/richEditorTooltips/controller.ts",
      "src/components/common/tooltips/MentionTooltip.tsx",
    ]) {
      expect(added(text, file)).not.toMatch(forbidden);
    }
    const mention = added(
      text,
      "src/components/common/tooltips/extensions/richEditorTooltips/mention.ts",
    );
    expect(mention).toContain("deleteRange(range)");
    expect(mention).toContain("onAgentsSelect?.()");
    expect(added(text, "src/components/common/Composer.tsx")).toContain(
      "onAgentsSelect: openAgents",
    );
    expect(added(text, "src/components/common/agents/AgentsComposer.tsx")).toContain(
      "captureEscKeyListener(onClose)",
    );
  });

  it("stays out of the ordinary install catalog until a release is published", () => {
    expect(artcraftCatalog.some((app) => app.id === skylineSource.id)).toBe(false);
  });

  it("refuses credentials in the public build and carries no first-party mark", () => {
    const build = read("build.sh");
    for (const name of ["TELEGRAM_API_ID", "TELEGRAM_API_HASH"]) {
      const result = NodeChildProcess.spawnSync(
        "bash",
        [NodePath.join(mods, "build.sh"), "unused"],
        {
          env: { PATH: process.env.PATH, [name]: "fixture" },
          encoding: "utf8",
        },
      );
      expect(result.status).toBe(3);
      expect(result.stderr).toContain("Do not pass Telegram credentials");
    }
    expect(build).toContain("exit 3");
    expect(build).not.toMatch(/echo[^\n]*\$\{?TELEGRAM_API_(ID|HASH)/);
    expect(build).not.toMatch(/^\s*set -x/m);
    expect(build).toContain("rm -rf public/get public/share");
    for (const name of NodeFS.readdirSync(NodePath.join(mods, "brand/src/assets")))
      expect(read(`brand/src/assets/${name}`)).not.toContain("M23.775 58.77");
  });
});
