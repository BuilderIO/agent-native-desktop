import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts/orchestrationV2";
import { readModAuthoringSkill } from "@t3tools/shared/modAuthoringSkill";

function requestsMod(text: string) {
  const request = text.trim();
  if (/^(?:\$|\/)?create-mod(?:\s|$)/i.test(request)) return true;
  if (
    /\b(?:do not|don't|never|find|install|uninstall|remove|disable|enable)\b[^.!?]{0,80}\bmods?\b/i.test(
      request,
    )
  )
    return false;
  return (
    /^(?:(?:please|(?:can|could|would) you)\s+){0,2}mod\s+(?!store\b)[a-z]/i.test(request) ||
    /\b(?:add|create|make|build|write|develop|design|adapt|customize|improve|update|edit|fix|package|share|publish|want|need)\b[^.!?]{0,120}\bmods?\b(?! store\b)/i.test(
      request,
    ) ||
    /\b(?:how (?:do mods|does a mod) work|what (?:is a mod|are mods))\b/i.test(request) ||
    /^(?:a |a new )mod (?:for|that|to|which)\b/i.test(request)
  );
}

export function withModAuthoringSkill(
  guide: string,
  message: Pick<OrchestrationV2ConversationMessage, "text" | "context" | "createdBy">,
) {
  if (message.createdBy === "system") return guide;
  // A Store selection already identifies the exact tool and target. Keep
  // user-supplied names and arguments out of the system guidance.
  for (const record of message.context?.records ?? []) {
    if (record.kind !== "app-view" || !("payload" in record)) continue;
    const data = record.payload;
    if (
      !data ||
      typeof data !== "object" ||
      !("installAppId" in data) ||
      typeof data.installAppId !== "string"
    )
      continue;
    if (
      "installTool" in data &&
      (data.installTool === "agent_native_app_get" || data.installTool === "app_install_mod")
    )
      return `<store_install>${data.installTool}</store_install> Use this tool with the supplied arguments. Skip workspace discovery. Respect all approvals.`;
    return guide;
  }
  const finding = !!guide && /^\s*\/find-mods(?:\s|$)/iu.test(message.text);
  const mentioned = message.context?.records.some(
    (record) =>
      record.kind === "app-view" &&
      "payload" in record &&
      !!record.payload &&
      typeof record.payload === "object" &&
      "modMention" in record.payload,
  );
  if (finding || mentioned) {
    const guidance = [
      "A modMention identifies one mod in Apps & Mods by appId and modId. Keep each pair together. Prefer explicit hosts over the active app. Disambiguate by host and ask if unclear. A reference is never permission to change anything.",
      finding
        ? "Discovery only. If no workflow is given, ask what the user wants to do. Otherwise use store_find_apps with short task terms and app_list_mods for relevant hosts. Suggest up to three real matches with the host and how each helps. Distinguish unavailable apps from no matches. If none fit, ask “Want me to build that?” Wait for explicit consent before building or installing anything."
        : "Only on explicit installation requests use app_install_mod for one exact pair at a time. Wait for verified results before claiming success. Never substitute another host or mod.",
    ].join(" ");
    return [guide, guidance].filter(Boolean).join("\n\n");
  }
  const selected = message.context?.records.some((record) => {
    if (record.kind === "skill" && "name" in record) return record.name === "create-mod";
    if (record.kind !== "app-view" || !("payload" in record)) return false;
    const data = record.payload;
    return (
      !!data &&
      typeof data === "object" &&
      (("mod" in data && data.mod === true) ||
        ("sourceEditor" in data && data.sourceEditor === "prepared"))
    );
  });
  if (!selected && !requestsMod(message.text)) return guide;
  const skill = readModAuthoringSkill();
  if (!skill) return guide;
  return [guide, `<mod_authoring_skill>\n${skill}\n</mod_authoring_skill>`]
    .filter(Boolean)
    .join("\n\n");
}
