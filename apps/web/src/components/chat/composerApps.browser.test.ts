import {
  appTagsToPlainText,
  formatAppTag,
  messageAppChipEntries,
  workspaceAppEntries,
} from "@agent-native/shell";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";
import { confirmDialogsFor, resetConfirmDialogForTests } from "../../confirmDialog";
import { recallComposerMessage } from "./composerPromptHistory";
import {
  acquireAppForMessage,
  composerAppItems,
  composerApps,
  explicitAppOpen,
  openTaggedApp,
} from "./composerApps";
import { acquireFromChat } from "../launcher/installChat";

const desktop = vi.hoisted(() => {
  const value = { enabledByDefault: true, source: vi.fn(), macToolsSupported: true };
  vi.stubGlobal("launcherPackages", value);
  return value;
});

vi.mock("../launcher/installChat", async (load) => ({
  ...(await load<typeof import("../launcher/installChat")>()),
  acquireFromChat: vi.fn(async () => ({ status: "opened" })),
}));
vi.mock("../launcher/library", async (load) => ({
  ...(await load<typeof import("../launcher/library")>()),
  isAppInstalled: (id: string) => id === "excalidraw",
}));

const ref = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("original") };
const text = "open [@Plannotator](app:plannotator)";
const source = () => ({ id: "one", text });
const request = { operation: "acquireApp", action: "get", app: "plannotator" } as const;
const current = () => true;
const results = (query: string) => composerAppItems(workspaceAppEntries(), query, "Apps");

it("uses the existing app tag in autocomplete, history and sent messages without launching", async () => {
  const [hit] = results("plann");
  expect(hit?.label).toBe("Plannotator");
  expect(hit?.match.header).toBe("Apps");
  const entry = hit!.match.entry;
  expect("open " + formatAppTag(entry)).toBe(text);
  expect(recallComposerMessage({ text }).prompt).toBe(text);
  expect(appTagsToPlainText(text)).toBe("open @Plannotator");
  expect(messageAppChipEntries(text, ["plannotator"], composerApps(workspaceAppEntries()))).toEqual(
    [entry],
  );
  expect(explicitAppOpen(text)).toBe(entry);
  expect(await openTaggedApp(entry, ref, current)).toBe("store");
  expect(acquireFromChat).not.toHaveBeenCalled();
  expect(desktop.source).not.toHaveBeenCalled();
});

it("opens installed apps only in the current requesting chat and keeps unrelated results", async () => {
  using cleanup = new DisposableStack();
  cleanup.defer(() => {
    desktop.enabledByDefault = true;
    vi.mocked(acquireFromChat).mockClear();
  });
  const entry = results("excali")[0]!.match.entry;
  expect(entry.appId).toBe("excalidraw");
  expect(results("")[0]?.match.entry.appId).toBe("excalidraw");
  expect(results("mail")[0]?.match.entry.appId).toBe("mail");
  expect(results("photoshop")[0]?.match.entry.appId).toBe("photocraft");
  expect(results("src/components")).toHaveLength(0);
  expect(results("calendar").some((item) => item.match.entry.appId === "calendar")).toBe(true);
  await openTaggedApp(entry, ref, () => false);
  await openTaggedApp(entry, ref, current);
  expect(acquireFromChat).toHaveBeenCalledExactlyOnceWith(ref, "excalidraw", "open", current);
  desktop.enabledByDefault = false;
  expect(results("plannotator")[0]?.match.entry.appId).toBe("plannotator");
  expect(explicitAppOpen(text)?.appId).toBe("plannotator");
});

it("keeps identically named workspace apps distinct from editors and ignores ambiguous requests", async () => {
  const workspace = {
    ...workspaceAppEntries()[0]!,
    workspaceId: "ws-team",
    workspaceName: "Team",
    appId: "plannotator",
    displayName: "Plannotator",
  };
  const rows = composerAppItems([workspace], "plannotator", "Apps");
  expect(rows.map((row) => formatAppTag(row.match.entry))).toEqual([
    "[@Plannotator](app:ws-team:plannotator)",
    "[@Plannotator](app:plannotator)",
  ]);
  expect(explicitAppOpen(text + " " + formatAppTag(workspace))).toBeUndefined();
  expect(explicitAppOpen("don't " + text)).toBeUndefined();
  expect(explicitAppOpen(text.replace("Plannotator", "Calendar"))).toBeUndefined();
  expect(explicitAppOpen(text.replace("plannotator", "ws-team:plannotator"))).toBeUndefined();
  expect(
    await acquireAppForMessage(ref, { ...request, app: "excalidraw" }, current, source),
  ).toEqual({ status: "unavailable" });
  expect(await acquireAppForMessage(ref, { ...request, action: "open" }, current, source)).toEqual({
    status: "unavailable",
  });
  expect(acquireFromChat).not.toHaveBeenCalled();
});

it("does not use a later message as consent for an earlier run", async () => {
  const stale = { ...request, installRunId: RunId.make("earlier") };
  const latest = () => ({ id: "later", text: "thanks", runId: RunId.make("later") });
  expect(await acquireAppForMessage(ref, stale, current, latest)).toEqual({
    status: "unavailable",
  });
  expect(acquireFromChat).not.toHaveBeenCalled();
});

it.each(["decline", "switch", "replace", "confirm"])(
  "requires the agent Get and consent for an uninstalled tag (%s)",
  async (outcome) => {
    using cleanup = new DisposableStack();
    cleanup.defer(resetConfirmDialogForTests);
    cleanup.defer(() => vi.mocked(acquireFromChat).mockClear());
    const confirmDialogs = confirmDialogsFor(window);
    cleanup.defer(confirmDialogs.subscribe(() => {}));
    let visible = true;
    let message = source();
    const visibleNow = () => visible;
    const pending = acquireAppForMessage(ref, request, visibleNow, () => message);
    expect(confirmDialogs.read()).toMatchObject({
      status: "confirming",
      message: "Install Plannotator",
    });
    expect(acquireFromChat).not.toHaveBeenCalled();
    if (outcome === "switch") visible = false;
    if (outcome === "replace") message = { ...message, id: "two" };
    confirmDialogs.respond(confirmDialogs.read(), outcome !== "decline");
    confirmDialogs.completeClose(confirmDialogs.read());
    if (outcome === "confirm") {
      expect((await pending).status).toBe("opened");
      expect(acquireFromChat).toHaveBeenCalledExactlyOnceWith(
        ref,
        "plannotator",
        "get",
        visibleNow,
      );
    } else {
      expect((await pending).status).toBe("declined");
      expect(acquireFromChat).not.toHaveBeenCalled();
    }
  },
);
