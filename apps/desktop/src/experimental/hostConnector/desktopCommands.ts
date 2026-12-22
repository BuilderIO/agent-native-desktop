// oxlint-disable effecttsgo/node-builtin-import -- Desktop owns the launcher root and the private consent file.
import { artcraftCatalog } from "@agent-native/shell/artcraftCatalog";
import type { LauncherCommand, LauncherResult } from "@agent-native/shell/launcherControl";
import * as NodePath from "node:path";
import * as Schema from "effect/Schema";
import type { DesktopLauncherHandoffRuntime } from "../../ipc/methods/launcherPackages.ts";
import { createConsentStore, type ConsentScope } from "./consentStore.ts";
import type { DesktopHandler, DesktopReply } from "./desktopSocket.ts";
import { isEditionEditor, readEditorEdition } from "./editorEdition.ts";

const app = { appId: Schema.String };
const expected = { ...app, expectedEditionId: Schema.optional(Schema.String) };
const call = { ...app, name: Schema.Literal("app_call_tool") };
const notesId = Schema.String.check(Schema.isPattern(/^(?:notes|ws-[0-9a-f]{16}:notes)$/));
const notesCall = {
  ...call,
  appId: notesId,
  target: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
};
const decodeNotes = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({ name: Schema.Literal("app_list_tools"), appId: notesId }),
    Schema.Struct({
      ...notesCall,
      tool: Schema.Literal("list-notes"),
      arguments: Schema.optionalKey(Schema.Record(Schema.String, Schema.Never)),
    }),
    Schema.Struct({
      ...notesCall,
      tool: Schema.Literal("get-note"),
      arguments: Schema.Struct({ id: Schema.NonEmptyString.check(Schema.isMaxLength(256)) }),
    }),
  ]),
  { onExcessProperty: "error" },
);

const Request = Schema.Union([
  Schema.Struct({ name: Schema.Literals(["desktop_catalog", "list_installed_apps"]) }),
  Schema.Struct({
    name: Schema.Literal("desktop_app"),
    ...app,
    operation: Schema.Literals(["status", "download", "update"]),
  }),
  Schema.Struct({ name: Schema.Literals(["app_get_context", "open_app"]), ...expected }),
  Schema.Struct({ name: Schema.Literal("app_list_tools"), ...app }),
  Schema.Struct({ ...call, tool: Schema.Literal("get_launcher_theme") }),
  Schema.Struct({
    ...call,
    tool: Schema.Literal("set_launcher_theme"),
    target: Schema.String,
    arguments: Schema.Struct({ enabled: Schema.Boolean }),
  }),
  Schema.Struct({ ...call, tool: Schema.Literal("undo_launcher_theme"), target: Schema.String }),
]);

export type ApprovalAction = "download" | "update" | "open" | "enable" | "disable" | "undo";
export interface DesktopAuthority {
  readonly root: string;
  readonly workspaceNotes?: (input: unknown, signal: AbortSignal) => Promise<unknown>;
  readonly runtime: DesktopLauncherHandoffRuntime;
  readonly approve: (action: ApprovalAction, name: string, signal: AbortSignal) => Promise<boolean>;
  readonly renderer: (request: LauncherCommand, signal: AbortSignal) => Promise<LauncherResult>;
}

const decodeRequest = Schema.decodeUnknownOption(Request, { onExcessProperty: "error" });
const packages = artcraftCatalog.filter((entry) => entry.web);
const unsupported = { status: "unsupported_capability" };
const stale = { status: "stale_target" };
const busy = { status: "busy" };

export function createDesktopHandler(authority: DesktopAuthority): DesktopHandler {
  const { root, runtime } = authority;
  const consent = createConsentStore(NodePath.join(root, "host-consent.json"));
  const has = (id: string, scope: ConsentScope) =>
    consent.check("claude-desktop", id, scope, { exactApp: true });
  let pending = false;

  return async (raw, signal, progress) => {
    const notes = decodeNotes(raw);
    if (notes._tag === "Some" && authority.workspaceNotes) {
      const command = notes.value;
      const selected = () =>
        authority.renderer({ action: "workspaceNotes", appId: command.appId }, signal);
      const before = await selected();
      if (
        signal.aborted ||
        before.status !== "workspace" ||
        !/^ws-[0-9a-f]{16}:notes$/.test(before.appId) ||
        (command.appId !== "notes" && command.appId !== before.appId)
      )
        return stale;
      const action =
        command.name === "app_list_tools"
          ? { name: command.name }
          : {
              name: command.tool,
              target: command.target,
              ...(command.tool === "get-note" ? { id: command.arguments.id } : {}),
            };
      const result = await authority.workspaceNotes(
        {
          appId: before.appId,
          environmentId: before.environmentId,
          ...(before.account === undefined ? {} : { account: before.account }),
          action,
        },
        signal,
      );
      if (
        !result ||
        typeof result !== "object" ||
        !("status" in result) ||
        typeof result.status !== "string"
      )
        return { status: "unavailable" };
      const after = await selected();
      if (
        signal.aborted ||
        after.status !== "workspace" ||
        before.selection !== after.selection ||
        before.appId !== after.appId ||
        before.environmentId !== after.environmentId ||
        before.account !== after.account
      )
        return stale;
      return result as DesktopReply;
    }
    const decoded = decodeRequest(raw);
    if (decoded._tag === "None") return unsupported;
    const command = decoded.value;
    if (!("appId" in command)) {
      if (command.name === "desktop_catalog")
        return {
          status: "ok",
          apps: packages.map(({ id, name, category, web }) => ({
            id,
            name,
            category,
            version: web!.version,
          })),
        };
      const installed = [];
      for (const item of packages) {
        signal.throwIfAborted();
        if (!(await has(item.id, "read"))) continue;
        const { version } = await runtime.packages.status(item.id);
        if (version && (await has(item.id, "read")))
          installed.push({ id: item.id, name: item.name, version });
      }
      return { status: "ok", apps: installed };
    }
    const { appId } = command;
    const item = packages.find((entry) => entry.id === appId);
    if (!item?.web) return unsupported;
    const release = item.web;
    const operation = command.name === "desktop_app" ? command.operation : undefined;
    const writePackage = operation === "download" || operation === "update";
    const edit = command.name === "app_call_tool" && command.tool !== "get_launcher_theme";
    const scope = writePackage || edit ? "modify" : command.name === "open_app" ? "launch" : "read";
    async function denied() {
      signal.throwIfAborted();
      const requiredScope = !(await has(appId, "read"))
        ? "read"
        : scope !== "read" && !(await has(appId, scope))
          ? scope
          : null;
      signal.throwIfAborted();
      return requiredScope && { status: "needs_consent", appId, requiredScope };
    }
    const blocked = await denied();
    if (blocked) return blocked;

    async function inspect() {
      const { version, canRollback } = await runtime.packages.status(appId);
      const source = runtime.source;
      const editor = isEditionEditor(appId);
      const status =
        editor && source ? await source.handle({ action: "editorStatus", id: appId }) : undefined;
      const edition = editor ? await readEditorEdition(root, appId) : undefined;
      const active =
        editor && source?.editorEdition
          ? await source.editorEdition(appId, version ?? "")
          : undefined;
      const servedId = active?.id ?? "stock";
      // Bundled editor-defaults still represent stock to MCP clients, matching readEditorEdition.
      const editionId = active?.id === "default" ? "stock" : servedId;
      const verified =
        !editor ||
        (!!source?.editorEdition &&
          !status?.previewing &&
          (edition?.kind === "saved"
            ? edition.editionId === editionId
            : edition?.kind === "stock" && (!active || active.id === "default")));
      return {
        servedId,
        appId,
        version: version ?? null,
        canRollback,
        editionId,
        verified,
        ...(edition ? { edition } : {}),
        ...(status
          ? {
              mod: {
                prepared: status.prepared === true,
                saved: status.saved === true,
                preview: status.preview === true,
                building: status.building === true,
                ...(status.buildAction === "prepare" ||
                status.buildAction === "upgrade" ||
                status.buildAction === "preview"
                  ? { action: status.buildAction }
                  : {}),
                ...(typeof status.buildStartedAt === "number"
                  ? { startedAt: status.buildStartedAt }
                  : {}),
                canRollback: status.canRollback === true,
              },
            }
          : {}),
      };
    }
    const { servedId, ...state } = await inspect();
    const revoked = await denied();
    if (revoked) return revoked;
    if (
      "expectedEditionId" in command &&
      command.expectedEditionId !== undefined &&
      command.expectedEditionId !== state.editionId
    )
      return stale;
    if (operation === "status" || command.name === "app_get_context")
      return {
        status: "ok",
        ...state,
        pinnedVersion: release.version,
        operations:
          !state.verified || state.mod?.building
            ? []
            : [
                state.version ? "open" : "download",
                ...(state.version &&
                state.version !== release.version &&
                !runtime.packages.version?.(appId)
                  ? ["update"]
                  : []),
              ],
        unsupported: ["clone", "build", "source_rollback", "canvas"],
      };
    if (!state.verified || state.mod?.building) return stale;
    const { version, editionId } = state;
    const served = runtime.packages.servedEditor?.(appId);
    const base = { appId, version: version ?? "", editionId };
    const generation = served?.generation ?? 0;
    if (command.name === "app_list_tools" || command.name === "app_call_tool") {
      const current =
        served?.theme &&
        served.editionId === servedId &&
        version === release.version &&
        release.matchTheme &&
        runtime.packages.version?.(appId) === version
          ? await authority.renderer({ ...base, generation, action: "inspect" }, signal)
          : undefined;
      const deniedRead = await denied();
      if (deniedRead) return deniedRead;
      if (command.name === "app_list_tools") {
        const tools =
          current?.status === "ok"
            ? [
                { name: "get_launcher_theme", readOnly: true },
                {
                  name: "set_launcher_theme",
                  targetRequired: true,
                  arguments: { enabled: "boolean" },
                },
                ...(current.canUndo ? [{ name: "undo_launcher_theme", targetRequired: true }] : []),
              ]
            : [];
        return {
          status: "ok",
          ...base,
          tools,
          ...(tools.length ? {} : { reason: "No supported active editor" }),
        };
      }
      if (current?.status !== "ok") return edit ? stale : unsupported;
      if (command.tool === "get_launcher_theme") return { ...base, ...current };
      if (
        current.target !== command.target ||
        (command.tool === "undo_launcher_theme"
          ? !current.canUndo
          : current.matchTheme === command.arguments.enabled)
      )
        return stale;
    }
    if (pending) return busy;
    if (operation === "download" && version) return { status: "already_installed" };
    if (operation === "update" && version === release.version) return { status: "up_to_date" };
    if (operation === "update" && (!version || runtime.packages.version?.(appId)))
      return unsupported;
    if (!writePackage && !version) return { status: "not_installed" };
    let action: ApprovalAction = "undo";
    if (writePackage) action = operation;
    else if (command.name === "open_app") action = "open";
    else if (command.name === "app_call_tool" && command.tool === "set_launcher_theme")
      action = command.arguments.enabled ? "enable" : "disable";
    pending = true;
    try {
      progress("Waiting for approval on this Mac");
      if (
        !(await authority.approve(
          action,
          writePackage ? item.name + " " + release.version : item.name,
          signal,
        ))
      )
        return { status: "declined" };
      signal.throwIfAborted();
      const fresh = await inspect();
      if (
        !fresh.verified ||
        fresh.version !== version ||
        fresh.editionId !== editionId ||
        fresh.servedId !== servedId ||
        fresh.mod?.building
      )
        return stale;
      const deniedWrite = await denied();
      if (deniedWrite) return deniedWrite;
      if (writePackage || command.name === "open_app") {
        const installed = await runtime.packages.ensure(
          appId,
          operation === "update" ? "now" : "manual",
          {
            signal,
            expectedVersion: version,
            onProgress: progress,
            beforeApply: async () => {
              if (await denied()) throw new Error("The request is no longer authorized.");
            },
          },
        );
        if (writePackage) return { status: "ok", appId, version: installed.version };
        if (installed.version !== version) return stale;
        const mounted = await inspect();
        if (
          !mounted.verified ||
          mounted.editionId !== editionId ||
          mounted.servedId !== servedId ||
          mounted.version !== version ||
          mounted.mod?.building
        )
          return stale;
        const loaded = runtime.packages.servedEditor?.(appId);
        const deniedOpen = await denied();
        if (deniedOpen) return deniedOpen;
        return {
          ...base,
          ...(await authority.renderer(
            {
              ...base,
              generation: loaded?.editionId === servedId ? loaded.generation : 0,
              action: "open",
              checkedAt: installed.checkedAt,
            },
            signal,
          )),
        };
      }
      if (command.name !== "app_call_tool") return unsupported;
      if (runtime.packages.servedEditor?.(appId)?.generation !== generation) return stale;
      const result = await authority.renderer(
        command.tool === "undo_launcher_theme"
          ? { ...base, generation, action: "undo", target: command.target }
          : {
              ...base,
              generation,
              action: "matchTheme",
              target: command.target,
              enabled: command.arguments.enabled,
            },
        signal,
      );
      return { ...base, ...result };
    } finally {
      pending = false;
    }
  };
}
