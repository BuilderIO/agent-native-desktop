// oxlint-disable effecttsgo/node-builtin-import -- Desktop and the bundled server read the same small, immutable resource.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

declare const __T3CODE_CREATE_MOD_SKILL__: string | undefined;

export const MOD_AUTHORING_SKILL_DIR = "skills/create-mod";

export function loadModAuthoringSkill(moduleDir: string) {
  const root = NodePath.resolve(moduleDir, "../../..");
  // A standalone CLI may be installed under a user's project. Never load its ancestors' skills.
  const entry = NodePath.relative(root, moduleDir).split(NodePath.sep).join("/");
  if (!["packages/shared/src", "apps/server/dist", "apps/desktop/dist-electron"].includes(entry))
    return "";
  const resources = /^(app|server)\.asar$/.test(NodePath.basename(root))
    ? NodePath.dirname(root)
    : root;
  try {
    return NodeFS.readFileSync(
      NodePath.join(resources, MOD_AUTHORING_SKILL_DIR, "SKILL.md"),
      "utf8",
    ).trim();
  } catch {
    return "";
  }
}

let skill: string | undefined;
export function readModAuthoringSkill() {
  return (skill ??=
    typeof __T3CODE_CREATE_MOD_SKILL__ === "string"
      ? __T3CODE_CREATE_MOD_SKILL__
      : loadModAuthoringSkill(import.meta.dirname));
}
