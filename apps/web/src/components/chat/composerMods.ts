import type { AppControlRequest, AppControlResult } from "@t3tools/contracts/agentNativeApps";
import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts/orchestrationV2";
import { createStoreSearch } from "@t3tools/shared/storeSearch";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";
import { requestConfirmDialog } from "../../confirmDialog";
import { modContext } from "../../lib/appViewContext";
import { lookupStoreMod, type StoreMod } from "../launcher/storeModCatalog";

function createModSearch(mods: readonly StoreMod[]) {
  return createStoreSearch(mods, (mod) => ({
    ...mod,
    text: [mod.text, mod.modId, mod.name.replaceAll(" ", "")].join(" "),
  }));
}
const searches = new WeakMap<readonly StoreMod[], ReturnType<typeof createModSearch>>();

export function composerModItems(mods: readonly StoreMod[], query: string, active?: string | null) {
  if (!mods.length || /[/.\\]/u.test(query)) return [];
  const search = searches.get(mods) ?? createModSearch(mods);
  searches.set(mods, search);
  const matches = search(query);
  // Host descriptions affect Store scores even for two identical titles.
  const preferred = (mod: StoreMod) =>
    mod.modFor === active && (!query || mod.name === matches[0]?.name);
  const ranked = active
    ? matches.toSorted((a, b) => Number(preferred(b)) - Number(preferred(a)))
    : matches;
  return ranked.slice(0, query ? 7 : 3).map((mod) => ({
    id: "mod:" + mod.modFor + ":" + mod.modId,
    type: "mod" as const,
    label: mod.name,
    description: mod.appName,
    mod,
  }));
}

export function modMentionContext(mod: StoreMod) {
  const label = mod.name.includes(mod.appName) ? mod.name : mod.name + " · " + mod.appName;
  return modContext(label, "Mod reference from Apps & Mods only.", undefined, undefined, {
    appId: mod.modFor,
    modId: mod.modId,
  });
}

type Message = Pick<OrchestrationV2ConversationMessage, "context"> & {
  id: string;
  text: string;
  runId?: string | null;
};
export function findingMods(text: string) {
  return /^\s*\/find-mods(?:\s|$)/iu.test(text);
}

export function modMentions(message: Message) {
  return (
    message.context?.records.flatMap((record) => {
      if (record.kind !== "app-view" || !("payload" in record)) return [];
      const data = record.payload;
      if (!data || typeof data !== "object" || !("modMention" in data)) return [];
      const tag = data.modMention;
      return tag && typeof tag === "object" && "appId" in tag && "modId" in tag ? [tag] : [];
    }) ?? []
  );
}

const declined = "No change. Ask the user to confirm one available mod and its host app.";
const requested =
  "Requested Get in Apps & Mods. Wait for the app installation chat to verify this exact mod. Do not retry or report it installed.";
const unavailable: AppControlResult = {
  status: "unavailable",
  message: declined,
};
const pending = new Set<string>();

// Only an authenticated Store turn can claim the actual installer. A reference
// in an ordinary chat can request Get, never supply a patch or release a claim.
export function requestMentionedMod(
  input: AppControlRequest,
  read: () => Message | undefined,
  current: () => boolean,
  get: (mod: StoreMod) => Promise<void>,
  previous?: Message,
  recheckRun?: () => Promise<boolean>,
) {
  if (input.action === "state" || input.action === "listMods") return;
  const message = read();
  if (input.action === "installMod" && input.installRunId && input.installRunId !== message?.runId)
    return unavailable;
  if (!message) return;
  if (findingMods(message.text)) {
    if (input.action !== "publish") return unavailable;
    return {
      status: "unavailable",
      publishBlockReason: "find_mods",
      message:
        // oxlint-disable-next-line t3code/no-untranslated-copy -- Private tool result for the agent.
        "This request is for browsing mods. Start a separate request from the saved change in History.",
    } satisfies AppControlResult;
  }
  if (input.action !== "installMod") return;
  const selected = modMentions(message);
  const tags = selected.length || !previous ? selected : modMentions(previous);
  if (!tags.length && (!previous || !findingMods(previous.text))) return;
  const app = input.app;
  const id = input.mods?.[0];
  if (
    !app ||
    !id ||
    input.mods?.length !== 1 ||
    (tags.length && !tags.some((tag) => tag.appId === app && tag.modId === id)) ||
    !current()
  )
    return unavailable;
  const key = JSON.stringify([message.id, app, id]);
  if (pending.has(key)) return unavailable;
  pending.add(key);
  const valid = () => current() && read()?.id === message.id;
  return (async (): Promise<AppControlResult> => {
    const mod = await lookupStoreMod(app, id);
    if (!mod || !valid()) return unavailable;
    const confirmed = await requestConfirmDialog(
      m(msg`Install ${{ name: mod.name + " · " + mod.appName }}`),
      { confirmLabel: m(msg("Get")) },
    );
    if (!confirmed || (input.installRunId && !(await recheckRun?.())) || !valid())
      return unavailable;
    await get(mod);
    return {
      status: "busy",
      message: requested,
    };
  })()
    .catch(() => unavailable)
    .finally(() => pending.delete(key));
}
