import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { COMPOSER_DRAFT_STORAGE_KEY, hydrateImagesFromPersisted } from "./composerDraftStore";
import { createMemoryStorage } from "./lib/storage";

// Two windows (and a cold third) on one saved thread, each with its own real composerDraftStore
// instance over shared localStorage. Another window removing an attachment must stay removed, and
// the prompt it leaves behind must not point at it, when a stale window edits the prompt later.

type DraftStore = (typeof import("./composerDraftStore"))["useComposerDraftStore"];
type Actions = ReturnType<DraftStore["getState"]>;

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const threadRef = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("cross-tab-attachments"));
const REFERENCE = "t3-context://v1/";

const textFile = {
  type: "file" as const,
  id: "notes",
  name: "notes.txt",
  mimeType: "text/plain",
  sizeBytes: 5,
  file: null,
  uploadedAttachmentId: "uploaded-notes",
  uploadEnvironmentId: ENVIRONMENT_ID,
};
const otherFile = {
  ...textFile,
  id: "other",
  name: "other.txt",
  uploadedAttachmentId: "uploaded-other",
};
const png = {
  id: "shot",
  name: "shot.png",
  mimeType: "image/png",
  sizeBytes: 1,
  dataUrl: "data:image/png;base64,AA==",
};

interface Kind {
  readonly label: string;
  readonly link: string;
  readonly attach: (tab: Actions) => Promise<void>;
  /** What the saved draft keeps this kind of attachment in. */
  readonly saved: (draft: SavedDraft) => ReadonlyArray<{ id: string }>;
}
interface SavedDraft {
  prompt: string;
  attachments: Array<{ id: string }>;
  files?: Array<{ id: string }>;
}

const KINDS: ReadonlyArray<Kind> = [
  {
    label: "ready text file",
    link: `[notes.txt](${REFERENCE}file/file_notes)`,
    attach: async (tab) => void tab.addFiles(threadRef, [textFile]),
    saved: (draft) => draft.files ?? [],
  },
  {
    label: "png",
    link: `[shot.png](${REFERENCE}image/image_shot)`,
    attach: async (tab) => {
      tab.addImages(threadRef, hydrateImagesFromPersisted([png]));
      await tab.syncPersistedAttachments(threadRef, [png]);
    },
    saved: (draft) => draft.attachments,
  },
];

describe.each(KINDS)("a saved thread with a $label open in two windows", (kind) => {
  let storage: ReturnType<typeof createMemoryStorage>;

  beforeEach(() => {
    storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);
    vi.stubGlobal("window", Object.assign(new EventTarget(), { localStorage: storage }));
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  const openTab = async (): Promise<Actions> => {
    vi.resetModules();
    return (await import("./composerDraftStore")).useComposerDraftStore.getState();
  };
  const settle = () => vi.advanceTimersByTimeAsync(300);
  const saved = (): SavedDraft =>
    JSON.parse(storage.getItem(COMPOSER_DRAFT_STORAGE_KEY) as string).state.draftsByThreadKey[
      scopedThreadKey(threadRef)
    ];
  const remove = (tab: Actions) =>
    kind.label === "png"
      ? tab.removeImage(threadRef, png.id)
      : tab.removeFile(threadRef, textFile.id);
  const append = (tab: Actions, word: string) =>
    tab.setPrompt(threadRef, `${tab.getComposerDraft(threadRef)?.prompt ?? ""} ${word}`);

  /** Windows A and B both load the saved draft; a cold C loads whatever is saved when asked. */
  const openWindows = async () => {
    const seeder = await openTab();
    seeder.setPrompt(threadRef, `see ${kind.link} ok`);
    await kind.attach(seeder);
    await settle();
    expect(kind.saved(saved())).toHaveLength(1);
    const a = await openTab();
    const b = await openTab();
    return { a, b };
  };
  const expectColdWindowKeeps = async (word: string) => {
    const cold = await openTab();
    const draft = cold.getComposerDraft(threadRef);
    expect(draft?.prompt).toContain(word);
    expect(draft?.prompt).not.toContain(REFERENCE);
    expect(draft?.files ?? []).toEqual([]);
    expect(draft?.persistedAttachments ?? []).toEqual([]);
  };

  it("keeps the removal when the other window then types a word", async () => {
    const { a, b } = await openWindows();
    remove(a);
    await settle();
    expect(kind.saved(saved())).toEqual([]);
    append(b, "word");
    await settle();
    expect(kind.saved(saved())).toEqual([]);
    expect(saved().prompt).toContain("word");
    expect(saved().prompt).not.toContain(REFERENCE);
    await expectColdWindowKeeps("word");
  });

  it("keeps the removal when the other window typed first", async () => {
    const { a, b } = await openWindows();
    append(b, "word");
    await settle();
    remove(a);
    await settle();
    expect(kind.saved(saved())).toEqual([]);
    expect(saved().prompt).not.toContain(REFERENCE);
    await expectColdWindowKeeps("word");
  });

  it("keeps an explicit local rewrite when removing an attachment", async () => {
    const { a, b } = await openWindows();
    append(b, "word");
    await settle();
    remove(a);
    a.setPrompt(threadRef, "use this instead");
    await settle();
    expect(saved().prompt).toBe("use this instead");
    await expectColdWindowKeeps("use this instead");
  });

  it("keeps a different file the other window attaches after the removal", async () => {
    const { a, b } = await openWindows();
    remove(a);
    await settle();
    b.addFiles(threadRef, [otherFile], { appendReference: true });
    await settle();
    const draft = saved();
    expect(draft.files?.map((file) => file.id)).toEqual(["other"]);
    expect(draft.attachments).toEqual([]);
    expect(draft.prompt).toContain(`${REFERENCE}file/file_other`);
    expect(draft.prompt).not.toContain(kind.link);
    const cold = await openTab();
    expect(cold.getComposerDraft(threadRef)?.files.map((file) => file.id)).toEqual(["other"]);
  });
});
