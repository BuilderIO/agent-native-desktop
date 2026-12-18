import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts";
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
