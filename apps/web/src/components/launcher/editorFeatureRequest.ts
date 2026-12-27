import { editorSourceById, editorSourceSpecs } from "@agent-native/shell/editorSources";
import type { ProjectId, ScopedThreadRef } from "@t3tools/contracts";
import { useComposerDraftStore } from "~/composerDraftStore";
import { stripInlineContextReferences } from "~/lib/composerContextReferences";
import { readProject, readThreadShell } from "~/state/entities";
import { t3App } from "./library";
import { hasT3, source } from "./sourceClient";
import type { usePreparedSourceChat } from "./useSourceChat";

// T3 has its own managed checkout outside the editor source catalog.
export function sourceEditor(id: string) {
  if (id === t3App.id) return hasT3 ? t3App : undefined;
  return editorSourceById(id);
}

// Only a direct request starts a listing. While it is open, follow-ups refine that listing.
function listingIntent(prompt: string, open: boolean) {
  if (open) return "refine" as const;
  const text = prompt
    .trim()
    .replaceAll("’", "'")
    .replace(/\s+/g, " ")
    .replace(
      /^(?:(?:can|could|would) you |i(?:'d like| want| need)(?: you)? to )?(?:please )?/i,
      "",
    );
  if (/^(?:edit|update|refine) (?:this |my |the )?mod listing\b/i.test(text))
    return "refine" as const;
  if (
    /^(?:publish|share) (?:this |my |a )?(?:custom )?mod(?:[.!?]?$| (?:for|with|called|named) )/i.test(
      text,
    ) ||
    /^(?:publish|share) (?:(?:this|that)(?: (?:change|edit))?|my (?:last |recent )?(?:changes?|edits?)) as (?:a )?(?:custom )?mod(?:[.!?]?$| (?:for|with|called|named) )/i.test(
      text,
    )
  )
    return "create" as const;
  return undefined;
}

// A hint for eager setup. Ordinary editor turns can still request preparation.
export function editorFeatureTarget(
  id: string,
  prompt: string,
  listingOpen = false,
  previousPreparedPrompt?: string,
) {
  const listing = listingIntent(prompt, listingOpen);
  const previous = previousPreparedPrompt && stripInlineContextReferences(previousPreparedPrompt);
  const appearanceFollowUp =
    previous &&
    id === "photocraft" &&
    (namedLayerCommentsAppearanceRequest(previous) || messageBoxAppearanceRequest(previous)) &&
    /^(?:(?:now|please) )?make (?:the |its )?(?:border|outline) (?:a little |slightly )?(?:thicker|thinner)[.!]?$/i.test(
      prompt.trim(),
    );
  if (!listing && !appearanceFollowUp && !isEditorFeatureRequest(id, prompt)) return undefined;
  const target = sourceEditor(id);
  return target && { id: target.id, name: target.name, listing };
}

// Match the owner of a control, not another app named as an export destination.
function namesControl(request: string, name: string) {
  const app = name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`\\bbutton in (?:the )?${app}\\b`).test(request)) return true;
  return new RegExp(
    `\\b${app}(?:'s)? (?:labell?ed )?(?:toolbar|sidebar|(?:\\w+ )?menu)\\b|` +
      `\\b(?:toolbar(?: button)?|sidebar|menu(?: item)?) (?:in|to|for|of|at the (?:top|bottom) of) (?:the )?${app}\\b`,
  ).test(request);
}

function normalizedRequest(id: string, prompt: string) {
  const text = prompt
    .toLowerCase()
    .replaceAll("’", "'")
    .replace(/"[^"\n]*"|“[^”\n]*”|(?:^|\s)['‘][^'\n]*'|`[^`\n]*`/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const correction = /^i (?:mean|meant) ([^,:]+)(?:, [^:]+)?:\s*/.exec(text);
  if (correction && sourceEditor(id)?.name.toLowerCase() !== correction[1]?.trim()) return "";
  return text
    .slice(correction?.[0].length ?? 0)
    .replace(/^(?:(?:can|could|would) you |i(?:'d like| want| need) you to )?(?:please )?/, "");
}

export function namedLayerCommentsAppearanceRequest(prompt: string) {
  const request = normalizedRequest("photocraft", prompt);
  const namesCommentInput =
    /\blayer comments(?: panel)?(?:'s)? (?:comment |message |text )?(?:box|field|input|composer)\b/.test(
      request,
    ) ||
    /\bthe (?:comment |message |text )?(?:box|field|input|composer) (?:in|of|for|inside|within) (?:the )?(?:photocraft(?:'s)? )?layer comments\b/.test(
      request,
    );
  return (
    !excludesEditorFeatureRequest(request) &&
    /^(?:(?:in|for) photocraft,? )?(?:give|make|change|style|add|set|remove|put|apply|adjust|restyle)\b/.test(
      request,
    ) &&
    /\bphotocraft\b/.test(request) &&
    namesCommentInput &&
    /\b(?:border|outline|padding|font|rounded corners|background)\b/.test(request) &&
    !/\b(?:selected|canvas|drawing|board)\b/.test(request)
  );
}

// In a confirmed PhotoCraft chat, “message box” refers to its Layer comments composer.
export function messageBoxAppearanceRequest(prompt: string) {
  const request = normalizedRequest("photocraft", prompt);
  return /^(?:give|make|change|style|add|set|remove) (?:the )?(?:message box|comment (?:box|field|input)) (?:a |an |the )?(?:thin |thick |accent(?:[- ]colou?red| colou?r) |[1-9] ?px )*(?:border|outline|padding|background|rounded corners)[.!]?(?: change nothing else[.!]?)?$/i.test(
    request,
  );
}

function excludesEditorFeatureRequest(request: string) {
  return (
    /\b(?:that|which) (?:says?|reads?|looks? like|shows? the words)\b/.test(request) ||
    /\b(?:don't|do not|never|without (?:changing|editing)|(?:note|label|text|card) (?:that says|about|saying|explaining|reading|with)|example of|without (?:writing|editing) code|mock-?up|wireframe|diagram|flowchart|illustration|screenshot|titled)\b/.test(
      request,
    )
  );
}

// Only explicit product changes leave the canvas. A feature mentioned in a
// diagram, quotation or question is not permission to start a coding turn.
function isEditorFeatureRequest(id: string, prompt: string) {
  const request = normalizedRequest(id, prompt);
  if (excludesEditorFeatureRequest(request)) return false;

  const editors = [...editorSourceSpecs, t3App];
  const owners = editors.filter((editor) => namesControl(request, editor.name));
  if (owners.some((editor) => editor.id !== id)) return false;

  if (
    id === "photocraft" &&
    (namedLayerCommentsAppearanceRequest(prompt) || messageBoxAppearanceRequest(request))
  )
    return true;

  // A labeled toolbar might be artwork. Require a named owner and a real menu control.
  if (/\blabell?ed\b/.test(request)) {
    return (
      owners.length > 0 &&
      !/[<>`]/.test(prompt) &&
      !/\b(?:canvas|frame|selection|markup)\b/.test(request) &&
      /^(?:add|build|create|implement) (?:a |the )?labell?ed toolbar\b/.test(request) &&
      /\b(?:(?:option|toggle|command|switch|checkbox) (?:in|under|to) (?:the )?(?:\w+ )?menu|menu (?:option|item|toggle|command))\b/.test(
        request,
      )
    );
  }

  if (/^let (?:me|us) (?:know|see|show|explain|draw|sketch|place)\b/.test(request)) return false;

  // A button drawn on the canvas can have the same name as an app control.
  const buttonOwner =
    /^change (?:the )?(.+?) so (?:[\w-]+ )*button (?:reads|says|displays)\b/.exec(request)?.[1] ??
    /^(?:make|change) (?:[\w.…-]+ )*button (?:in|on) (?:the )?(.+?)(?:'s home screen)? (?:to )?(?:read|say|display)\b/.exec(
      request,
    )?.[1];
  if (
    buttonOwner &&
    /\b(?:selected|(?:on|in|inside) (?:(?:the|this|my|a) )?(?:canvas|frame|drawing|board|selection))\b/.test(
      request,
    )
  )
    return false;

  const target =
    buttonOwner ??
    /^(?:edit|change) (?:the )?(.+?) source(?: code)? so \S/.exec(request)?.[1] ??
    /^customize (?:the |this )?(.+?)(?: app| editor)? (?:in code\b|so \S)/.exec(request)?.[1];
  if (target) {
    return (
      target === "app" ||
      target === "editor" ||
      editors.some((editor) => editor.id === id && editor.name.toLowerCase() === target)
    );
  }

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
  onPreparing?: () => void,
) {
  const authorized = request.runtimeMode === "auto" || request.runtimeMode === "full-access";
  const prepared = await prepareEditorSource(
    request.appId,
    current,
    activeWorkspace,
    onPreparing,
    authorized,
  );
  if (typeof prepared === "string") return prepared;
  if (!current()) return "stale";
  await send({ ...request, ...prepared, isCurrent: current });
  return "started";
}

export async function prepareEditorSource(
  id: string,
  current: () => boolean,
  activeWorkspace?: string,
  onPreparing?: () => void,
  authorized?: boolean,
  thread?: string,
  background?: boolean,
  ownerMessageId?: string,
) {
  if (!current()) return "stale";
  let workspace = activeWorkspace;
  if (!workspace || (background && ownerMessageId)) {
    const operation =
      id === t3App.id
        ? {
            action: "prepare" as const,
            ...(background ? { background } : {}),
            ...(background && ownerMessageId ? { ownerMessageId } : {}),
          }
        : {
            action: "editorPrepare" as const,
            id,
            ...(authorized ? { authorized } : {}),
            ...(background ? { background } : {}),
            ...(background && ownerMessageId ? { ownerMessageId } : {}),
          };
    const prepared = await (onPreparing ? source(operation, onPreparing) : source(operation));
    if (!current()) return "stale";
    if (prepared.setupIssue === "cancelled") return "cancelled";
    if (prepared.blocked === "identity") return "blocked";
    if (prepared.setupIssue || !prepared.workspace) return "failed";
    workspace = prepared.workspace;
  }

  // Check against the saved edition without copying its diff into chat.
  const chatSave = thread && id !== t3App.id ? { thread } : undefined;
  const { draftDigest, proposalStamp, interruptedSave } = await source({
    action: "sourceDraft",
    id,
    workspace,
    ...(chatSave && { chatSave }),
  });
  if (!current()) return "stale";
  if (draftDigest === undefined) return "failed";
  if (draftDigest && !(chatSave && interruptedSave)) return "dirty";
  return {
    workspace,
    baseline: {
      digest: draftDigest,
      stamp: proposalStamp,
      ...(draftDigest && { interruptedSave: true }),
    },
  };
}
