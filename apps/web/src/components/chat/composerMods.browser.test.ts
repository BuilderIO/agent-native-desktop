import { RunId } from "@t3tools/contracts/baseSchemas";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import { expect, it, vi } from "vite-plus/test";
import { confirmDialogsFor, resetConfirmDialogForTests } from "../../confirmDialog";
import { lookupStoreMod } from "../launcher/storeModCatalog";
import { composerModItems, modMentionContext, requestMentionedMod } from "./composerMods";
import { recallComposerMessage } from "./composerPromptHistory";
import {
  searchSlashCommandItems,
  slashCommandItemsForPromptPosition,
} from "./composerSlashCommandSearch";

const desktop = vi.hoisted(() => {
  const value = {
    enabledByDefault: true,
    source: vi.fn(async () => ({})),
    macToolsSupported: true,
  };
  vi.stubGlobal("launcherPackages", value);
  return value;
});

const input = {
  operation: "appControl",
  action: "installMod",
  app: "plannotator",
  mods: ["check-anchors"],
} as const;
async function selection() {
  const plan = await lookupStoreMod("plannotator", "check-anchors");
  const stack = await lookupStoreMod("stackedit", "check-anchors");
  return [plan!, stack!];
}

it("preserves both exact hosts for the same mod name in the menu, draft and history", async () => {
  const mods = await selection();
  expect(composerModItems(mods, "checkanchors", "stackedit").map((item) => item.id)).toEqual([
    "mod:stackedit:check-anchors",
    "mod:plannotator:check-anchors",
  ]);
  expect(composerModItems(mods, "checkanchors", "plannotator")[0]?.id).toBe(
    "mod:plannotator:check-anchors",
  );
  expect(composerModItems(mods, "plannotator").map((item) => item.mod.modFor)).toEqual([
    "plannotator",
  ]);
  expect(composerModItems(mods, "snorkel")).toEqual([]);
  expect(composerModItems(mods, "src/")).toEqual([]);
  const records = mods.map(modMentionContext);
  expect(records.map((r) => r.label)).toEqual([
    "Check anchors · Plannotator",
    "Check anchors · StackEdit",
  ]);
  const text = "Compare " + records.map(formatComposerContextReference).join(" and ");
  const recalled = recallComposerMessage({ text, context: { version: 1, records } });
  expect(recalled.prompt).toBe(text);
  expect(recalled.mentions.appViewContexts).toEqual(records);
  expect(desktop.source).not.toHaveBeenCalled();
  expect(await lookupStoreMod("graphviz", "shortest-route")).toMatchObject({
    id: "graphviz:shortest-route",
    modId: "shortest-route",
  });
  expect(await lookupStoreMod("clips", "clips-loop-selection")).toMatchObject({
    name: "Loop selection",
  });
});

it("keeps provider commands searchable and only suggests discovery at the start", () => {
  const command = {
    id: "slash:find-mods",
    type: "slash-command",
    command: "find-mods",
    label: "/find-mods",
    description: "Find mods",
  } as const;
  const items = [command, { ...command, id: "slash:model", command: "model" as const }];
  expect(searchSlashCommandItems(items, "find-mo")[0]).toBe(command);
  expect(slashCommandItemsForPromptPosition(items, false)).toEqual([items[1]]);
});

it("blocks discovery mutations, ambiguous IDs, missing hosts and mismatched pairs", async () => {
  const mods = await selection();
  const message = {
    id: "one",
    text: "Compare",
    context: { version: 1 as const, records: mods.map(modMentionContext) },
  };
  const get = vi.fn();
  const current = () => true;
  for (const request of [
    { ...input, installRunId: RunId.make("earlier") },
    { ...input, app: "graphviz" },
    { ...input, mods: ["check-overlaps"] },
    { ...input, mods: ["check-anchors", "check-overlaps"] },
  ]) {
    expect(await requestMentionedMod(request, () => message, current, get)).toMatchObject({
      status: "unavailable",
    });
  }
  expect(
    await requestMentionedMod(
      input,
      () => ({ ...message, text: "/find-mods check my anchors" }),
      current,
      get,
    ),
  ).toMatchObject({ status: "unavailable" });
  const gone = modMentionContext({ ...mods[0]!, modFor: "unavailable" });
  expect(
    await requestMentionedMod(
      { ...input, app: "unavailable" },
      () => ({ ...message, context: { version: 1, records: [gone] } }),
      current,
      get,
    ),
  ).toMatchObject({ status: "unavailable" });
  expect(
    requestMentionedMod({ ...input, action: "listMods" }, () => message, current, get),
  ).toBeUndefined();
  expect(
    requestMentionedMod(input, () => ({ text: "plain", id: "two" }), current, get),
  ).toBeUndefined();
  expect(get).not.toHaveBeenCalled();
});

it.each(["decline", "switch", "stop", "replace", "confirm", "followup"])(
  "only hands the confirmed pair to Store Get once (%s)",
  async (outcome) => {
    using cleanup = new DisposableStack();
    cleanup.defer(resetConfirmDialogForTests);
    const confirmDialogs = confirmDialogsFor(window);
    cleanup.defer(confirmDialogs.subscribe(() => {}));
    const mods = await selection();
    const records = mods.map(modMentionContext);
    let id = "one";
    let visible = true;
    const runId = RunId.make("active");
    let running = true;
    const read = () => ({
      id,
      runId,
      text: "Install the Plannotator one",
      context: { version: 1 as const, records: outcome === "followup" ? [] : records },
    });
    const get = vi.fn(async () => {});
    const request = () =>
      requestMentionedMod(
        { ...input, installRunId: runId },
        read,
        () => visible,
        get,
        {
          id: "prior",
          text: "/find-mods check anchors",
        },
        async () => running,
      );
    const pending = request();
    await vi.waitFor(() =>
      expect(confirmDialogs.read()).toMatchObject({
        status: "confirming",
        message: "Install Check anchors · Plannotator",
      }),
    );
    expect(await request()).toMatchObject({ status: "unavailable" });
    expect(get).not.toHaveBeenCalled();
    if (outcome === "stop") running = false;
    if (outcome === "switch") visible = false;
    if (outcome === "replace") id = "two";
    confirmDialogs.respond(confirmDialogs.read(), outcome !== "decline");
    confirmDialogs.completeClose(confirmDialogs.read());
    const result = await pending;
    if (outcome === "confirm" || outcome === "followup") {
      expect(result?.status).toBe("busy");
      expect(get).toHaveBeenCalledExactlyOnceWith(mods[0]);
    } else {
      expect(result?.status).toBe("unavailable");
      expect(get).not.toHaveBeenCalled();
    }
  },
);
