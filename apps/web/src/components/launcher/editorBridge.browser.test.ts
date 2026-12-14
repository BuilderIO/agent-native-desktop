import { EnvironmentId, ProviderInstanceId } from "@t3tools/contracts";
import { bindSelectedItem } from "~/lib/selectedItem";
import {
  currentAppDocument,
  currentAppSelection,
  registerWorkspaceAppAssistantMentions,
} from "@agent-native/shell";
import { expect, it, vi } from "vite-plus/test";
import { attachEditorBridge, editVisibleSelection } from "./editorBridge";
import { setEditor, toggleEditorChat } from "./library";
import { requestConfirmDialog } from "~/confirmDialog";

vi.mock("~/confirmDialog", () => ({ requestConfirmDialog: vi.fn() }));
vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  readPrimaryEnvironmentId: () => "local",
}));

const target = "12345678-abcd-4000-8012-123456789012";
const edit = {
  operation: "editSelection",
  name: "Hero",
  opacity: 0.4,
  target,
  confirm: false,
} as const;
const visible = () => true;

it.each(["figcraft", "photocraft", "photo-copy-1"])(
  "edits only the live selected document in %s side chat",
  async (id) => {
    const app = id.startsWith("photo-copy-") ? "photocraft" : id;
    const delivered: unknown[] = [];
    let port!: MessagePort;
    const guest = {
      postMessage(_msg: unknown, _origin: string, ports: MessagePort[]) {
        port = ports[0]!;
        port.onmessage = ({ data }) => {
          if (data.type === "editSelection") {
            delivered.push(data);
            port.postMessage({ type: "editResult", id: data.id, ok: true }, []);
          }
        };
      },
    } as unknown as Window;
    const detach = attachEditorBridge(
      guest,
      id,
      app,
      location.protocol + "//" + app + ".artcraft.invalid/",
    )!;
    let unbind: (() => void) | undefined;
    const select = async (doc: string, token: string) => {
      port.postMessage(
        {
          type: "selection",
          item: {
            id: "2",
            documentId: doc,
            kind: "layer",
            title: "Cover",
            metadata: { count: 1, editTarget: token },
          },
        },
        [],
      );
      await vi.waitFor(() => expect(currentAppSelection("editor:" + id)?.documentId).toBe(doc));
      unbind?.();
      unbind = bindSelectedItem("side-chat", currentAppSelection("editor:" + id)!);
    };
    try {
      setEditor(id, true);
      await select("a", target);
      if (app === "photocraft")
        expect(await editVisibleSelection({ ...edit, fill: "#800080" }, visible)).toBe(false);
      expect(await editVisibleSelection(edit, () => false)).toBe(false);
      toggleEditorChat();
      expect(await editVisibleSelection(edit, visible)).toBe(false);
      setEditor("other", true);
      expect(await editVisibleSelection(edit, visible)).toBe(false);
      setEditor(id, true);
      vi.mocked(requestConfirmDialog).mockResolvedValueOnce(false);
      expect(await editVisibleSelection({ ...edit, confirm: true }, visible)).toBe(false);
      vi.mocked(requestConfirmDialog).mockImplementationOnce(async () => {
        await select("b", "12345678-abcd-4000-8012-123456789013");
        return true;
      });
      expect(await editVisibleSelection({ ...edit, confirm: true }, visible)).toBe(false);
      expect(await editVisibleSelection(edit, visible)).toBe(false);
      expect(delivered).toEqual([]);
      const fresh = currentAppSelection("editor:" + id)!.metadata.editTarget as string;
      expect(await editVisibleSelection({ ...edit, target: fresh }, visible)).toBe(true);
      unbind?.();
      expect(await editVisibleSelection({ ...edit, target: fresh }, visible)).toBe(false);
      expect(delivered).toEqual([
        expect.objectContaining({ name: "Hero", opacity: 0.4, target: fresh }),
      ]);
      if (app === "photocraft") {
        const key = "editor:" + id;
        for (const documentId of [null, "42", null, "bad"]) {
          port.postMessage({ type: "selection", documentId, item: null });
          await vi.waitFor(() =>
            expect(currentAppDocument(key)).toBe(documentId === "bad" ? undefined : documentId),
          );
          expect(currentAppSelection(key)).toBeNull();
          expect(await editVisibleSelection({ ...edit, target: fresh }, visible)).toBe(false);
        }
      }
    } finally {
      unbind?.();
      detach();
      port.close();
      setEditor(null);
    }
    expect(currentAppSelection("editor:" + id)).toBeNull();
    expect(currentAppDocument("editor:" + id)).toBeUndefined();
  },
);

it.each(["figcraft", "photocraft"])(
  "delivers explicit mentions in %s without an always-on bot",
  async (id) => {
    const deliver = vi.fn(async () => true);
    const stop = registerWorkspaceAppAssistantMentions({
      environmentId: EnvironmentId.make("local"),
      editorsOnly: true,
      assistants: [],
      editorRecipients: [
        { name: "Local", handle: "editor-pi", editorProvider: ProviderInstanceId.make("pi") },
      ],
      deliver,
    });
    let port!: MessagePort;
    const received: unknown[] = [];
    const guest = {
      postMessage(_msg: unknown, _origin: string, ports: MessagePort[]) {
        port = ports[0]!;
        port.onmessage = ({ data }) => received.push(data);
      },
    } as unknown as Window;
    const detach = attachEditorBridge(
      guest,
      id,
      id,
      location.protocol + "//" + id + ".artcraft.invalid/",
    )!;
    const mention = {
      handle: "editor-pi",
      prompt: "What color?",
      source: "session:7:layer-2",
      deliveryId: "post",
    };
    try {
      setEditor(id);
      await vi.waitFor(() =>
        expect(received).toContainEqual({
          type: "assistants",
          assistants: [{ name: "Local", handle: "editor-pi" }],
        }),
      );
      if (id === "photocraft") {
        port.postMessage({ type: "mention", mention, id: 1 });
        await vi.waitFor(() =>
          expect(received).toContainEqual({ type: "result", id: 1, ok: false }),
        );
        port.postMessage({
          type: "selection",
          documentId: "7",
          item: {
            id: "2",
            documentId: "7",
            title: "Violet",
            kind: "layer",
            metadata: { count: 1 },
          },
        });
      }
      port.postMessage({ type: "mention", mention, id: 2 });
      await vi.waitFor(() => expect(received).toContainEqual({ type: "result", id: 2, ok: true }));
      expect(deliver).toHaveBeenCalledExactlyOnceWith(
        id,
        "editor:" + id,
        expect.objectContaining({ editorProvider: "pi", prompt: "What color?" }),
      );
    } finally {
      detach();
      stop();
      port.close();
      setEditor(null);
    }
  },
);

it.each([
  ["figcraft", "figcraft", true, true, 1],
  ["a click that is no longer fresh", "figcraft", false, true, 0],
  ["another editor", "photocraft", true, true, 0],
  ["a desktop without the bridge", "figcraft", true, false, 0],
] as const)(
  "pastes natively for the guest's click: %s",
  async (_name, id, active, bridge, calls) => {
    const pasteAsText = vi.fn(async () => {});
    vi.stubGlobal("desktopBridge", bridge ? { pasteAsText } : undefined);
    Object.defineProperty(navigator, "userActivation", {
      configurable: true,
      value: { isActive: active },
    });
    let port!: MessagePort;
    const guest = {
      postMessage(_msg: unknown, _origin: string, ports: MessagePort[]) {
        port = ports[0]!;
      },
    } as unknown as Window;
    const origin = location.protocol + "//" + id + ".artcraft.invalid/";
    const detach = attachEditorBridge(guest, id, id, origin)!;
    try {
      setEditor(id, true);
      port.postMessage({ type: "paste" });
      // Port messages arrive in order: once the selection after it is seen, the paste was handled.
      port.postMessage({
        type: "selection",
        item: { id: "2", documentId: "a", kind: "layer", title: "Cover", metadata: { count: 1 } },
      });
      await vi.waitFor(() => expect(currentAppSelection("editor:" + id)).not.toBeNull());
      expect(pasteAsText).toHaveBeenCalledTimes(calls);
    } finally {
      detach();
      port.close();
      setEditor(null);
      vi.unstubAllGlobals();
      Reflect.deleteProperty(navigator, "userActivation");
    }
  },
);
