import { useSyncExternalStore } from "react";
import { msg } from "gt-react";
import type { AppManageResult } from "@t3tools/contracts/agentNativeApps";
import type { ArtcraftApp } from "@agent-native/shell/artcraftCatalog";
import {
  LABS_ORIGIN,
  DESKTOP_ORIGIN_ALLOWLIST,
  desktopWorkspaces,
  currentWorkspaceAppMode,
  openWorkspaceApp,
  type WorkspaceAppMode,
  resolveWorkspaceApps,
  withDispatchPane,
} from "@agent-native/shell";
import type {
  PersonalHead,
  PersonalLibrary,
  PersonalReply,
  PersonalRequest,
} from "@t3tools/shared/personalApps";
import { m } from "~/i18n/messages";
import { readPrimaryEnvironmentId } from "~/state/environments";
import { randomUUID } from "~/lib/utils";
import { confirmDesktopAction } from "../desktopUpdate.toast";
import { toastManager } from "../ui/toast";
import { runBackgroundAction } from "./backgroundAction";
import { source } from "./sourceClient";
import {
  acquire,
  canLaunch,
  canGet,
  canMakeMod,
  editors,
  installedModFlags,
  personalLinkKey as key,
  isAppInstalled,
  noteModChanges,
  preferences,
} from "./library";
import { runtimeMods, portableFlags as flags } from "./runtimeMods";
import { startAppInstall } from "./installChat";

// These statuses go only to the caller of the management tool.
const messages = {
  busy: "Sync already in progress.",
  cancelled: "Cancelled.",
  unsupported: "Open a supported installed app.",
  absent: "No private copy.",
  matching: "Local and private copies match.",
  different: "Private version differs. Confirm before replacing either copy.",
};
type Result = typeof AppManageResult.Type;
type State = {
  library?: PersonalLibrary;
  busy: ReadonlySet<string>;
  issues: ReadonlyMap<string, string>;
};
let state: State = { busy: new Set(), issues: new Map() };
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
export function usePersonalLibrary() {
  return useSyncExternalStore(subscribe, () => state);
}
function publish(next: Partial<State>) {
  state = { ...state, ...next };
  for (const fn of listeners) fn();
}
function issue(app: string, message?: string) {
  const issues = new Map(state.issues);
  if (message) issues.set(app, message);
  else issues.delete(app);
  publish({ issues });
}
export function canSync(app: ArtcraftApp) {
  return (
    canLaunch(app) &&
    canGet(app) &&
    (canMakeMod(app) || Object.values(runtimeMods).some((mod) => mod.supports(app.id)))
  );
}
function portable(id: string) {
  const current = installedModFlags(id);
  return flags(id)
    .filter((flag) => current.includes(flag))
    .sort();
}

// A link belongs to one local install and one signed-in account. Discovery alone never opts in.

function linked(id: string, owner: string): PersonalHead | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(key(id)) ?? "null");
    if (
      value?.owner === owner &&
      value.environment === readPrimaryEnvironmentId() &&
      value.item?.app === id
    )
      return value.item;
  } catch {
    /* An unreadable link grants no permission to upload. */
  }
  return undefined;
}
export function following(item: PersonalHead, owner: string) {
  const prior = linked(item.app, owner);
  return prior?.revision === item.revision && prior.digest === item.digest;
}
export function unlink(id: string) {
  localStorage.removeItem(key(id));
  issue(id);
}
function acknowledge(owner: string, item: PersonalHead) {
  localStorage.setItem(
    key(item.app),
    JSON.stringify({ environment: readPrimaryEnvironmentId(), owner, item }),
  );
  issue(item.app);
}
async function request(input: Omit<PersonalRequest, "environment">): Promise<PersonalReply> {
  const environment = readPrimaryEnvironmentId();
  if (!environment) return { status: "offline" };
  const current = epoch;
  const { personal } = await source({
    action: "personalApps",
    personal: { ...input, environment },
  });
  if (current !== epoch || environment !== readPrimaryEnvironmentId()) return { status: "changed" };
  return personal ?? { status: "offline" };
}
function reason(result: PersonalReply) {
  switch (result.status) {
    case "private":
      return m(msg("Check for sensitive information or large changes before syncing."));
    case "changed":
      return m(msg("The app changed. Check both versions before continuing."));
    case "offline":
      return m(msg("Couldn’t reach your account. Your local app is still available."));
    case "signed-out":
      return m(msg("Sign in to Agent Native to sync your apps."));
    case "incompatible":
      return m(msg("Update the app on both devices to use the same version."));
    default:
      return m(msg("Couldn’t sync this app. Save any open edits and try again."));
  }
}
let epoch = 0;
let reading: Promise<PersonalReply> | undefined;
async function list() {
  if (!reading) {
    const pending = request({ operation: "list" }).catch(() => ({ status: "offline" }) as const);
    reading = pending;
    void pending.then((reply) => {
      if (reading !== pending) return;
      reading = undefined;
      if (reply.status === "library") publish({ library: reply.library });
      else if (reply.status === "signed-out") clearPersonalLibrary();
    });
  }
  return reading;
}
export function watchPersonalLibrary() {
  let timer: number | undefined;
  const schedule = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void refreshPersonalLibrary(), 800);
  };
  const events = ["launcher-source-updated", "launcher-mods-changed", "online", "focus"];
  for (const event of events) window.addEventListener(event, schedule);
  const interval = window.setInterval(schedule, 300000);
  schedule();
  return () => {
    window.clearTimeout(timer);
    window.clearInterval(interval);
    for (const event of events) window.removeEventListener(event, schedule);
    clearPersonalLibrary();
  };
}
function clearPersonalLibrary() {
  epoch++;
  reading = undefined;
  state = { busy: new Set(), issues: new Map() };
  publish({});
}
const active = new Set<string>();
async function reserve(id: string, work: () => Promise<Result>): Promise<Result> {
  if (active.has(id)) return { status: "busy", message: messages.busy };
  active.add(id);
  publish({ busy: new Set(active) });
  try {
    return await work();
  } catch {
    return { status: "failed", message: reason({ status: "failed" }) };
  } finally {
    active.delete(id);
    publish({ busy: new Set(active) });
  }
}

async function save(
  library: PersonalLibrary,
  app: string,
  local: string,
  expected?: string,
): Promise<Result> {
  const reply = await request({
    operation: "save",
    app,
    owner: library.owner,
    mods: portable(app),
    local,
    ...(expected ? { expected } : {}),
  });
  if (reply.status !== "saved") return { status: "failed", message: reason(reply) };
  acknowledge(library.owner, reply.item);
  if (state.library?.owner === library.owner) {
    const latest = state.library;
    publish({
      library: { ...latest, items: [...latest.items.filter((x) => x.app !== app), reply.item] },
    });
  }
  return { status: "ok", message: m(msg("Saved to your account.")) };
}

// On reconnect compare the current kept version with the last acknowledged pair.
// A missing remote, another writer or another account can never authorize an upload.
async function refreshPersonalLibrary() {
  const result = await list();
  if (result.status !== "library") {
    if ((result.status === "offline" || result.status === "failed") && state.library) {
      for (const item of state.library.items)
        if (following(item, state.library.owner)) issue(item.app, reason(result));
    }
    return;
  }
  const { library } = result;
  for (const item of library.items) {
    const app = item.app;
    if (!following(item, library.owner) || !isAppInstalled(app) || active.has(app)) continue;
    const outcome = await reserve(app, async () => {
      const local = await request({
        operation: "inspect",
        owner: library.owner,
        app,
        mods: portable(app),
      });
      if (local.status !== "local") return { status: "failed", message: reason(local) };
      if (local.digest === item.digest) return { status: "ok", message: "" };
      if (
        !following(item, library.owner) ||
        state.library?.owner !== library.owner ||
        !isAppInstalled(app)
      )
        return { status: "declined", message: "" };
      return save(library, app, local.digest, item.revision);
    });
    if (state.library?.owner === library.owner)
      issue(app, outcome.status === "failed" ? outcome.message : undefined);
  }
}

export async function openSyncAccount(mode: WorkspaceAppMode = "fullPage") {
  const dispatch = resolveWorkspaceApps(
    withDispatchPane(desktopWorkspaces()),
    DESKTOP_ORIGIN_ALLOWLIST,
  ).entries.find(
    (entry) => entry.catalogId === "dispatch" && new URL(entry.url).origin === LABS_ORIGIN,
  );
  if (dispatch) await openWorkspaceApp(dispatch, mode, { persist: false });
}
const declined = { status: "declined", message: messages.cancelled } as const;
type Action = "status" | "install" | "restore" | "uninstall";
export async function managePersonalApp(id: string, action: Action): Promise<Result> {
  const app = editors.find((entry) => entry.id === id);
  if (!app || !canSync(app) || !isAppInstalled(id))
    return { status: "unavailable", message: messages.unsupported };
  return reserve(id, () => change(app, action, false));
}
async function change(app: ArtcraftApp, action: Action, fromUI: boolean): Promise<Result> {
  const id = app.id;
  const prior = state.library;
  const listing = await list();
  if (listing.status !== "library") {
    if (fromUI && listing.status === "signed-out") await openSyncAccount(currentWorkspaceAppMode());
    return { status: "unavailable", message: reason(listing) };
  }
  const { library } = listing;
  const { owner } = library;
  const item = library.items.find((x) => x.app === id);
  const name = app.name;
  if (
    prior &&
    (prior.owner !== owner ||
      (action !== "status" && prior.items.find((x) => x.app === id)?.revision !== item?.revision))
  )
    return { status: "failed", message: reason({ status: "changed" }) };
  if (action === "uninstall") {
    if (!item) return { status: "unavailable", message: messages.absent };
    if (
      !(await confirmDesktopAction({
        title: m(msg`Remove ${{ name }} from your account?`),
        description: m(
          msg("This stops sync on all devices. Installed copies stay on each device."),
        ),
        confirm: m(msg("Remove")),
      }))
    )
      return declined;
    const reply = await request({ operation: "remove", app: id, owner, expected: item.revision });
    if (reply.status !== "removed") return { status: "failed", message: reason(reply) };
    unlink(id);
    await list();
    return { status: "ok", message: m(msg("Removed from your account.")) };
  }
  const before = portable(id);
  const local = await request({ operation: "inspect", app: id, owner, mods: before });
  if (local.status !== "local") return { status: "failed", message: reason(local) };
  const same = item?.digest === local.digest;
  if (action === "status")
    return {
      status: "ok",
      message: !item ? messages.absent : same ? messages.matching : messages.different,
    };
  if (action === "install") {
    const replace = item && !same;
    if (
      !(await confirmDesktopAction({
        title: replace
          ? m(msg("Replace the version in your account?"))
          : m(msg`Sync ${{ name }} across devices?`),
        description: m(
          msg(
            "Saved changes and supported preferences will sync privately to your Agent Native account. Chats, files and sign-ins stay on this device.",
          ),
        ),
        warning: replace
          ? m(
              msg(
                "Your account has different changes. This will replace them with this device’s version.",
              ),
            )
          : undefined,
        confirm: replace ? m(msg("Replace")) : m(msg("Turn on sync")),
      }))
    )
      return declined;
    if (!isAppInstalled(id) || state.library?.owner !== owner) return declined;
    return save(
      library,
      id,
      local.digest,
      item?.revision ?? library.removed.find((x) => x.app === id)?.revision,
    );
  }
  if (!item) return { status: "unavailable", message: messages.absent };
  const installed = isAppInstalled(id);
  if (
    !(await confirmDesktopAction({
      title: m(msg`Restore ${{ name }} from your account?`),
      description: m(
        msg(
          "Only restore changes you trust. They can run code on this device. Future saves will sync privately to your account.",
        ),
      ),
      warning:
        !same && local.customized && installed
          ? m(
              msg(
                "This device has different changes. Its saved source will stay in version history.",
              ),
            )
          : undefined,
      confirm: m(msg("Restore")),
    }))
  )
    return declined;
  let restored: Extract<PersonalReply, { status: "restored" }> | undefined;
  async function apply(signal: AbortSignal) {
    if (signal.aborted || state.library?.owner !== owner || installed !== isAppInstalled(id))
      return declined;
    const reply = await request({
      operation: "restore",
      owner,
      app: id,
      expected: item!.revision,
      local: local.status === "local" ? local.digest : "",
      mods: portable(id),
    });
    if (reply.status === "cancelled" || signal.aborted) return declined;
    if (reply.status !== "restored") return { status: "failed" as const, message: reason(reply) };
    restored = reply;
    return { status: "ok" as const, message: m(msg("Restored from your account.")) };
  }
  function finish(): Result {
    if (!restored || !isAppInstalled(id) || state.library?.owner !== owner) return declined;
    const supported: readonly string[] = flags(id);
    if (JSON.stringify(portable(id)) !== JSON.stringify(before))
      return { status: "failed", message: reason({ status: "changed" }) };
    const other = installedModFlags(id).filter((flag) => !supported.includes(flag));
    preferences(id, { mods: [...other, ...restored.mods] });
    if (JSON.stringify(portable(id)) !== JSON.stringify(restored.mods))
      return { status: "failed", message: reason({ status: "changed" }) };
    acknowledge(owner, restored.item);
    noteModChanges([{ appId: id, id: randomUUID() }]);
    window.dispatchEvent(new Event("launcher-source-updated"));
    return { status: "ok", message: m(msg("Restored from your account.")) };
  }
  if (!installed) {
    const location = window.location.href;
    const current = () => window.location.href === location;
    const install = startAppInstall(id, current, { fromEditor: false });
    let result: Result = declined;
    const outcome = await acquire(app, {
      current,
      install,
      restore: async (signal) => {
        result = await apply(signal);
        return result.status === "ok";
      },
    });
    return outcome === "declined" ? (result.status === "ok" ? declined : result) : finish();
  }
  const execute = async (signal: AbortSignal) => {
    const result = await apply(signal);
    return result.status === "ok" ? finish() : result;
  };
  return fromUI
    ? runBackgroundAction({
        appId: id,
        action: "restore",
        modId: "personal",
        title: m(msg`Restore ${{ name }} from my account`),
        execute,
      })
    : execute(new AbortController().signal);
}
export async function personalAction(app: ArtcraftApp, action: Action) {
  const result = await reserve(app.id, () => change(app, action, true));
  if (result.status !== "declined" && result.status !== "busy")
    toastManager.add({ type: result.status === "ok" ? "success" : "error", title: result.message });
}
