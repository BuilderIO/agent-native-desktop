import { editorSourceById } from "@agent-native/shell/editorSources";
import type { ProjectId, ScopedThreadRef } from "@t3tools/contracts";
import { useComposerDraftStore } from "~/composerDraftStore";
import { readProject, readThreadShell } from "~/state/entities";
import { t3App } from "./library";
import { hasT3, source } from "./sourceClient";
import type { usePreparedSourceChat } from "./useSourceChat";

// T3 has its own managed checkout outside the editor source catalog.
export function editorFeatureTarget(id: string, prompt: string) {
  if (!isEditorFeatureRequest(id, prompt)) return undefined;
  if (id === t3App.id) return hasT3 ? t3App : undefined;
  return editorSourceById(id);
}

// Only explicit product changes leave the canvas. A feature mentioned in a
// diagram, quotation or question is not permission to start a coding turn.
function isEditorFeatureRequest(id: string, prompt: string) {
  const text = prompt
    .toLowerCase()
    .replaceAll("’", "'")
    .replace(/"[^"\n]*"|“[^”\n]*”|(?:^|\s)['‘][^'\n]*'|`[^`\n]*`/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const request = text.replace(
    /^(?:(?:can|could|would) you |i(?:'d like| want| need) you to )?(?:please )?/,
    "",
  );
  if (/\b(?:that|which) (?:says?|reads?|looks? like|shows? the words)\b/.test(request))
    return false;
  if (
    /\b(?:don't|do not|never|without (?:changing|editing)|(?:note|label|text|card) (?:that says|about|saying|explaining|reading|with)|example of|without (?:writing|editing) code|mock-?up|wireframe|diagram|flowchart|illustration|screenshot|titled)\b/.test(
      request,
    )
  )
    return false;

  // A label usually describes canvas content. Require both the active app and
  // an explicit menu control before treating a labeled toolbar as a feature.
  if (/\blabell?ed\b/.test(request)) {
    return (
      id === "figcraft" &&
      !/[<>`]/.test(prompt) &&
      /^add a labell?ed toolbar (?:at the (?:top|bottom) of|to) figcraft with an? (?:[\w-]+ ){0,3}option (?:in|under) (?:the )?view menu[.!?]?$/.test(
        request,
      )
    );
  }

  if (/^let (?:me|us) (?:know|see|show|explain|draw|sketch|place)\b/.test(request)) return false;

  // Requests for an ongoing capability need not name the UI used to invoke it.
  if (
    /^(?:make it so (?:i|we|users) can|(?:allow|enable) (?:me|us|users) to|let users|i (?:want|need) to be able to) \w/.test(
      request,
    )
  )
    return true;
  if (
    /^(?:make|change|update) (?:the |this )?(?:app|editor) (?:so |to |support|remember|always|automatically)/.test(
      request,
    )
  )
    return true;

  if (
    !/^(?:add|build|implement|create|introduce|integrate|enable|give me|i want|i need|i'd like|let me|let us)\b/.test(
      request,
    )
  )
    return false;
  return (
    (/^let (?:me|us) /.test(request) &&
      /\b(?:every|multiple|several|automatically|by default)\b/.test(request)) ||
    /\b(?:drag[- ]and[- ]drop|snapping|auto[- ]?save|keyboard navigation) (?:to|in|for) (?:the |this )?(?:app|editor|canvas)\b/.test(
      request,
    ) ||
    /\b(?:support for|ability to|option to|new feature|plugin|keyboard shortcut|hotkey|toolbar button|menu item)\b/.test(
      request,
    ) ||
    /\b(?:button|toggle|command|tool|widget|panel|shortcut)s?\b.*\b(?:that|which|to (?:let|allow|enable|export|import|save|toggle|insert|open|switch)|i can|we can|(?:in|to|on) (?:the |this )?(?:toolbar|sidebar|menu))\b/.test(
      request,
    ) ||
    /\b(?:reusable|custom|new) (?:tool|widget|shortcut|plugin)s?\b/.test(request)
  );
}

// Project switches reach the stores before React commits the new composer.
// Recheck the same records used to bootstrap the turn after every await.
export function editorChatMatchesProject(
  ref: ScopedThreadRef,
  projectId: ProjectId,
  workspaceRoot: string,
) {
  const chat = readThreadShell(ref) ?? useComposerDraftStore.getState().getDraftSessionByRef(ref);
  return (
    chat?.projectId === projectId &&
    readProject({ environmentId: ref.environmentId, projectId })?.workspaceRoot === workspaceRoot
  );
}

export async function startEditorFeature(
  request: Omit<Parameters<ReturnType<typeof usePreparedSourceChat>>[0], "workspace" | "isCurrent">,
  current: () => boolean,
  send: ReturnType<typeof usePreparedSourceChat>,
  activeWorkspace?: string,
) {
  const id = request.appId;
  if (!current()) return "stale";
  let workspace = activeWorkspace;
  if (!workspace) {
    const prepared = await source(
      id === t3App.id ? { action: "prepare" } : { action: "editorPrepare", id },
    );
    if (!current()) return "stale";
    if (prepared.setupIssue === "cancelled") return "cancelled";
    if (prepared.blocked === "identity") return "blocked";
    if (prepared.setupIssue || !prepared.workspace) return "failed";
    workspace = prepared.workspace;
  }

  // Check against the saved edition without copying its diff into chat.
  const { draftDigest } = await source({ action: "sourceDraft", id, workspace });
  if (!current()) return "stale";
  if (draftDigest === undefined) return "failed";
  if (draftDigest) return "dirty";
  await send({ ...request, workspace, isCurrent: current });
  return "started";
}
